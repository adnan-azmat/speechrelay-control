import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  contentDeletions,
  playgroundGrants,
  storedSessions,
} from "@/db/schema";
import {
  CONTENT_TIERS,
  ContentTooLargeError,
  contentBlobClientFromEnv,
  contentPrefix,
  quoteSegment,
  type ContentBlobClient,
  type SessionBlobDirectory,
} from "@/lib/content-blob";
import { contentOwners, retryContentDeletions } from "@/lib/content-deletion";

const MAX_RETENTION_SECONDS = 7776000;

// Bounds for one sync request. The blob store is the only unbounded input, so a
// page view must never walk an account's whole history. Enumeration is capped
// per owner and unknown sessions are capped per request, bounding the
// downloads and inserts one request can do. A session already in the table is
// skipped before any download, so a capped pass still makes forward progress
// and the next request continues with directories it has not materialised yet.
export const MAX_DIRECTORIES_PER_OWNER = 500;
export const MAX_SYNC_SESSIONS = 25;
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024;

type Owner = {
  kind: "api" | "playground";
  id: string;
  provider: string | null;
  providerAccountId: string | null;
};

type Manifest = {
  session_id: string;
  surface: "playground" | "api";
  project_id: string | null;
  key_id: string;
  mode: string;
  started_utc: string;
  ended_utc: string;
  audio_seconds: number;
  retention_seconds: number;
};

// Only "complete" means storage was checked; an empty history after any other
// status must not be presented as "no stored sessions".
export type SyncResult = {
  status: "complete" | "unconfigured" | "failed";
  inserted: number;
};

export async function syncSessionsForUser(
  userId: string,
  client: ContentBlobClient | null = contentBlobClientFromEnv(),
): Promise<SyncResult> {
  if (!client) return { status: "unconfigured", inserted: 0 };
  try {
    const db = getDb();
    await retryContentDeletions(userId, client);
    const { account, grants, projectIds } = await contentOwners(db, userId);
    // Storage's 90-day retention cap means an older grant's blobs are gone.
    const cutoff = Date.now() - MAX_RETENTION_SECONDS * 1000;
    // An erased key is never listed again, so content still awaiting deletion
    // (including a late upload) cannot be materialised into history.
    const erased = new Set(
      grants.length === 0
        ? []
        : (
            await db
              .select({ owner: contentDeletions.owner })
              .from(contentDeletions)
              .where(
                and(
                  eq(contentDeletions.sessionId, ""),
                  inArray(
                    contentDeletions.owner,
                    grants.map((grant) => grant.keyId),
                  ),
                ),
              )
          ).map((row) => row.owner),
    );
    const owners: Owner[] = [
      ...grants
        .filter(
          (grant) =>
            grant.grantedAt.valueOf() >= cutoff && !erased.has(grant.keyId),
        )
        .map((grant) => ({
          kind: "playground" as const,
          id: grant.keyId,
          provider: account?.provider ?? null,
          providerAccountId: account?.providerAccountId ?? null,
        })),
      ...projectIds.map((id) => ({
        kind: "api" as const,
        id,
        provider: null,
        providerAccountId: null,
      })),
    ];
    const prefix = contentPrefix();
    const directories = await mapConcurrent(
      owners.flatMap((owner) =>
        CONTENT_TIERS.map((tier) => async () => ({
          owner,
          directories: await client.listSessionDirectories(
            `${prefix}/${tier}/${quoteSegment(owner.id)}/`,
            MAX_DIRECTORIES_PER_OWNER,
          ),
        })),
      ),
      8,
    );
    // Only directories we have never materialised are worth reading. Without
    // this, every page load re-downloads a manifest and a transcript for every
    // session the account has ever recorded, which grows without bound. The
    // query deliberately ignores deletedAt: a soft-deleted row still holds the
    // session id, so a deleted session is skipped here and never re-read.
    const candidates = directories.flatMap(({ owner, directories: found }) =>
      found.map((directory) => ({ owner, directory })),
    );
    const known = new Set(
      candidates.length === 0
        ? []
        : (
            await db
              .select({ sessionId: storedSessions.sessionId })
              .from(storedSessions)
              .where(
                inArray(
                  storedSessions.sessionId,
                  candidates.map(({ directory }) => directory.sessionId),
                ),
              )
          ).map((row) => row.sessionId),
    );
    const inserts = await mapConcurrent(
      candidates
        .filter(({ directory }) => !known.has(directory.sessionId))
        .slice(0, MAX_SYNC_SESSIONS)
        .map(
          ({ owner, directory }) =>
            () =>
              syncDirectory(db, client, owner, directory).catch((cause) => {
                if (cause instanceof ContentTooLargeError) {
                  // One oversized blob skips its own session; it must not cost
                  // the whole page's sync or the other directories.
                  logSyncError("content_sync.too_large", cause);
                  return false;
                }
                throw cause;
              }),
        ),
      8,
    );
    return { status: "complete", inserted: inserts.filter(Boolean).length };
  } catch (cause) {
    // Azure is optional: history remains available when content sync is down.
    // The error TYPE only. A blob path carries a key_id and an exception
    // string is not a safe place to risk one, which is the same rule
    // `content_ship.py` follows on the worker side.
    logSyncError("content_sync.failed", cause);
    return { status: "failed", inserted: 0 };
  }
}

function logSyncError(event: string, cause: unknown) {
  console.error(
    `${event} error=${cause instanceof Error ? cause.name : "unknown"}`,
  );
}

async function syncDirectory(
  db: ReturnType<typeof getDb>,
  client: ContentBlobClient,
  owner: Owner,
  directory: SessionBlobDirectory,
): Promise<boolean> {
  const manifestText = await client.readText(
    `${directory.blobPrefix}manifest.json`,
    MAX_MANIFEST_BYTES,
  );
  if (!manifestText) return false;
  const manifest = parseManifest(manifestText);
  if (!manifest || manifest.session_id !== directory.sessionId) return false;
  // The worker names the surface from the verified key record. A playground
  // manifest also carries its organization's Playground project for usage,
  // so project_id alone must never decide ownership (#103).
  if (
    manifest.surface !== owner.kind ||
    (owner.kind === "api" && manifest.project_id !== owner.id) ||
    (owner.kind === "playground" && manifest.key_id !== owner.id)
  ) {
    return false;
  }
  const playground = owner.kind === "playground";
  const transcript = await client.readText(
    `${directory.blobPrefix}transcript.jsonl`,
    MAX_TRANSCRIPT_BYTES,
  );
  if (transcript === null) return false;
  const startedAt = new Date(manifest.started_utc);
  const endedAt = new Date(manifest.ended_utc);
  if (Number.isNaN(startedAt.valueOf()) || Number.isNaN(endedAt.valueOf()))
    return false;
  return db.transaction(async (tx) => {
    if (playground) {
      // Erasure locks the same grant row before tombstoning, so this check sees
      // an erasure that committed after this sync listed the prefix.
      const [grant] = await tx
        .select({ keyId: playgroundGrants.keyId })
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, owner.id))
        .for("share");
      const [erased] = await tx
        .select({ owner: contentDeletions.owner })
        .from(contentDeletions)
        .where(
          and(
            eq(contentDeletions.owner, owner.id),
            eq(contentDeletions.sessionId, ""),
          ),
        );
      if (!grant || erased) return false;
    }
    const rows = await tx
      .insert(storedSessions)
      .values({
        sessionId: manifest.session_id,
        surface: owner.kind,
        keyId: manifest.key_id,
        provider: playground ? owner.provider : null,
        providerAccountId: playground ? owner.providerAccountId : null,
        projectId: playground ? null : manifest.project_id,
        mode: manifest.mode,
        startedAt,
        endedAt,
        audioSeconds: manifest.audio_seconds,
        audioBlobPath: `${directory.blobPrefix}audio.wav`,
        transcriptJsonl: transcript,
        retentionSeconds: manifest.retention_seconds,
        expiresAt: new Date(
          startedAt.valueOf() + manifest.retention_seconds * 1000,
        ),
      })
      // A conflict must not resurrect content whose deletion the user requested.
      .onConflictDoNothing({ target: storedSessions.sessionId })
      .returning({ sessionId: storedSessions.sessionId });
    return rows.length === 1;
  });
}

export function parseManifest(value: string): Manifest | null {
  try {
    const manifest = JSON.parse(value) as Partial<Manifest>;
    if (
      typeof manifest.session_id !== "string" ||
      // Manifests before schema 2 carry no surface; never guess one.
      (manifest.surface !== "playground" && manifest.surface !== "api") ||
      (manifest.project_id !== null &&
        typeof manifest.project_id !== "string") ||
      typeof manifest.key_id !== "string" ||
      typeof manifest.mode !== "string" ||
      typeof manifest.started_utc !== "string" ||
      typeof manifest.ended_utc !== "string" ||
      typeof manifest.audio_seconds !== "number" ||
      typeof manifest.retention_seconds !== "number"
    )
      return null;
    return manifest as Manifest;
  } catch {
    return null;
  }
}

async function mapConcurrent<T>(tasks: Array<() => Promise<T>>, limit: number) {
  const results: T[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) {
        const task = tasks[next++];
        if (task) results.push(await task());
      }
    }),
  );
  return results;
}
