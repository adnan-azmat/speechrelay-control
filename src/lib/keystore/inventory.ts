import { classifyFailure, type ClassifiedFailure } from "@/lib/errors";

/**
 * A bounded, read-only look at the key Table (#218).
 *
 * `TableKeyStore.list` reads the whole partition into memory, which is fine for
 * a ledger total and wrong for recovery: a table that grows, or a service that
 * stalls, turns it into unbounded work with no answer. This adapter reads one
 * page at a time, stops at an entry, byte or time bound or when the caller
 * cancels, and hands back the continuation to resume from. It never writes,
 * adopts or deletes a record; it only says what shape each record has.
 *
 * Memory is bounded by one SDK page (at most 1000 rows) plus the accepted
 * entries: `maxBytes` is measured after the SDK has built the page, so it
 * limits what is kept, not what a single page may briefly hold.
 *
 * What it returns deliberately omits the verifier material (salt, digest),
 * the label and the project id: an inventory is a diagnostic, and a diagnostic
 * may end up in a log. Deciding who owns a key needs the database and is a
 * later step.
 */

export type InventoryShape =
  /** A record the worker's verifier can authenticate against. */
  | "credential"
  /** A revocation merged onto a row that had no credential (revoke of an absent key). */
  | "partial_tombstone"
  /** Anything else: a wrong key id, missing or malformed verifier fields. */
  | "malformed";

export type InventoryEntry = {
  /** The row key when it has the key-id shape; otherwise null, never the raw text. */
  keyId: string | null;
  shape: InventoryShape;
  revoked: boolean;
  /** Only meaningful for a credential; a missing or unreadable expiry is false. */
  expired: boolean;
  /** The record names a project. Not proof of ownership. */
  attributed: boolean;
  playground: boolean;
};

export type InventoryStop =
  | "exhausted"
  | "entries"
  | "bytes"
  | "deadline"
  | "cancelled"
  | "error"
  | "invalid_continuation";

export type InventoryResult = {
  entries: InventoryEntry[];
  /**
   * Resume here. Null with "complete" coverage means the end was reached; null
   * with "partial" means no page was accepted and the scan starts over.
   */
  continuation: string | null;
  /** "complete" means every row from the starting point to the end was read. */
  coverage: "complete" | "partial";
  stopped: InventoryStop;
  error?: ClassifiedFailure;
  pages: number;
  bytes: number;
};

export type InventoryBounds = {
  pageSize: number;
  maxEntries: number;
  maxBytes: number;
  deadlineMs: number;
};

/** Hard ceilings a caller cannot raise. Azure pages hold at most 1000 rows. */
export const INVENTORY_LIMITS: InventoryBounds = {
  pageSize: 1000,
  maxEntries: 5000,
  maxBytes: 8 * 1024 * 1024,
  deadlineMs: 60_000,
};

type Page = unknown[] & { continuationToken?: string };

/** The part of the installed TableClient this reads. */
export type InventoryTableClient = {
  listEntities(options: {
    queryOptions: { filter: string };
    abortSignal: AbortSignal;
  }): {
    byPage(settings: {
      maxPageSize: number;
      continuationToken?: string;
    }): AsyncIterator<Page>;
  };
};

const KEY_ID = /^[a-z2-7]{16}$/;
const HEX = (length: number) => new RegExp(`^[0-9a-f]{${length}}$`);
const SALT = HEX(32);
const DIGEST = HEX(64);
// What the worker's `datetime.fromisoformat` reads from a record this project
// wrote: UTC, 0, 3 or 6 fractional digits, a literal +00:00.
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3}|\.\d{6})?\+00:00$/;
const stamp = (value: unknown) =>
  typeof value === "string" && STAMP.test(value);

export function classifyEntity(
  entity: Record<string, unknown>,
  now: Date,
): InventoryEntry {
  const rowKey = entity.rowKey;
  const keyId =
    typeof rowKey === "string" && KEY_ID.test(rowKey) ? rowKey : null;
  const revoked =
    typeof entity.revoked_at === "string" && entity.revoked_at !== "";
  const hasVerifier =
    typeof entity.salt === "string" && typeof entity.digest === "string";
  let shape: InventoryShape = "malformed";
  if (
    keyId !== null &&
    entity.key_id === keyId &&
    hasVerifier &&
    SALT.test(entity.salt as string) &&
    DIGEST.test(entity.digest as string) &&
    stamp(entity.created_at) &&
    (entity.expires_at == null || stamp(entity.expires_at))
  ) {
    shape = "credential";
  } else if (
    revoked &&
    entity.salt === undefined &&
    entity.digest === undefined &&
    entity.key_id === undefined
  ) {
    shape = "partial_tombstone";
  }
  const expiresAt =
    typeof entity.expires_at === "string" ? Date.parse(entity.expires_at) : NaN;
  const scopes = typeof entity.scopes === "string" ? entity.scopes : "";
  return {
    keyId,
    shape,
    revoked,
    expired: shape === "credential" && expiresAt <= now.getTime(),
    attributed:
      typeof entity.project_id === "string" && entity.project_id !== "",
    playground: scopes.split(",").includes("surface_playground"),
  };
}

/**
 * The SDK decodes a continuation as base64 JSON and would throw a parse error
 * quoting it; a stored or passed-in token is checked here first, so a lost or
 * corrupted marker stops the scan cleanly instead of restarting it. A token
 * carries the next row key as the service sent it, so treat it like a row key
 * when deciding where it may be written. A well-formed token from a different
 * scan cannot be told apart; coverage is only ever "from where it started".
 * Both keys are the service's opaque markers (`1!8!YXBpa2V5` for "apikey"),
 * so the partition cannot be checked here; the query's filter still holds.
 */
function validContinuation(token: string): boolean {
  if (token.length > 2048) return false;
  try {
    const decoded = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
    return (
      typeof decoded === "object" &&
      decoded !== null &&
      typeof decoded.nextPartitionKey === "string" &&
      decoded.nextPartitionKey !== "" &&
      (decoded.nextRowKey === undefined ||
        typeof decoded.nextRowKey === "string")
    );
  } catch {
    return false;
  }
}

function bounded(requested: Partial<InventoryBounds>): InventoryBounds {
  const pick = (name: keyof InventoryBounds) => {
    const value = requested[name];
    const ceiling = INVENTORY_LIMITS[name];
    return typeof value === "number" && Number.isInteger(value) && value > 0
      ? Math.min(value, ceiling)
      : ceiling;
  };
  return {
    pageSize: pick("pageSize"),
    maxEntries: pick("maxEntries"),
    maxBytes: pick("maxBytes"),
    deadlineMs: pick("deadlineMs"),
  };
}

export async function scanKeyInventory(
  client: InventoryTableClient,
  options: {
    continuation?: string | null;
    bounds?: Partial<InventoryBounds>;
    signal?: AbortSignal;
    now?: Date;
  } = {},
): Promise<InventoryResult> {
  const limits = bounded(options.bounds ?? {});
  const now = options.now ?? new Date();
  const start = options.continuation ?? undefined;
  const result: InventoryResult = {
    entries: [],
    continuation: start ?? null,
    coverage: "partial",
    stopped: "exhausted",
    pages: 0,
    bytes: 0,
  };
  if (start !== undefined && !validContinuation(start)) {
    // Not echoed back: a caller looping on the token would never leave it.
    result.stopped = "invalid_continuation";
    result.continuation = null;
    return result;
  }

  const deadline = new AbortController();
  const deadlineAt = Date.now() + limits.deadlineMs;
  const timer = setTimeout(() => deadline.abort(), limits.deadlineMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;
  // `resume` is always the token that fetches the page not yet accepted, so a
  // page dropped for a bound or lost to an error is read again next time.
  let resume = start;
  let ended = false;
  try {
    for (;;) {
      const room = limits.maxEntries - result.entries.length;
      if (room <= 0) {
        result.stopped = "entries";
        break;
      }
      // The timer cannot fire while pages keep resolving without real I/O.
      if (Date.now() >= deadlineAt) deadline.abort();
      if (signal.aborted) throw signal.reason;
      // One request per page, sized to the room left, so the service's $top
      // keeps a page inside the entry bound.
      const next = await client
        .listEntities({
          queryOptions: { filter: "PartitionKey eq 'apikey'" },
          abortSignal: signal,
        })
        .byPage({
          maxPageSize: Math.min(limits.pageSize, room),
          continuationToken: resume,
        })
        .next();
      if (next.done) {
        resume = undefined;
        ended = true;
        break;
      }
      const page = next.value;
      result.pages += 1;
      const size = Buffer.byteLength(JSON.stringify(page), "utf8");
      // A page is accepted whole or not at all: the SDK resumes only at a page
      // boundary, so keeping half a page would skip the other half next time.
      if (page.length > room || result.bytes + size > limits.maxBytes) {
        result.stopped = page.length > room ? "entries" : "bytes";
        break;
      }
      result.bytes += size;
      for (const entity of page) {
        result.entries.push(
          classifyEntity(entity as Record<string, unknown>, now),
        );
      }
      // An empty page with a continuation is normal (the service stops a
      // query at its own time limit); only a missing token ends the table.
      resume = page.continuationToken;
      if (resume === undefined) {
        ended = true;
        break;
      }
    }
    if (ended) result.coverage = "complete";
  } catch (error) {
    if (options.signal?.aborted) result.stopped = "cancelled";
    else if (deadline.signal.aborted) result.stopped = "deadline";
    else {
      result.stopped = "error";
      result.error = classifyFailure(error);
    }
  } finally {
    clearTimeout(timer);
  }
  result.continuation = resume ?? null;
  return result;
}
