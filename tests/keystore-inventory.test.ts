import { describe, expect, it } from "vitest";
import {
  classifyEntity,
  scanKeyInventory,
  type InventoryTableClient,
} from "@/lib/keystore/inventory";
import {
  offlineTableClient,
  tableError,
  type Reply,
} from "./helpers/table-transport";

const NOW = new Date("2026-09-25T12:00:00Z");
const SENTINELS = {
  salt: "5e".repeat(16),
  digest: "d1".repeat(32),
  label: "sentinel-key-label",
  project: "sentinel-project-0b1c",
};

/** A row as Azure Table stores it, in the worker's field names. */
function row(keyId: string, fields: Record<string, unknown> = {}) {
  return {
    PartitionKey: "apikey",
    RowKey: keyId,
    key_id: keyId,
    label: SENTINELS.label,
    created_at: "2026-09-01T00:00:00.000000+00:00",
    revoked_at: null,
    salt: SENTINELS.salt,
    digest: SENTINELS.digest,
    project_id: SENTINELS.project,
    scopes: "",
    expires_at: null,
    ...fields,
  };
}

const id = (letter: string) => letter.repeat(16);

/**
 * Azure's continuation headers are opaque markers, not the key itself:
 * `1!<length>!<base64>` (measured 2026-09-26, #217: a literal "apikey" check
 * refused the production table's first token).
 */
const marker = (key: string) => {
  const encoded = Buffer.from(key).toString("base64");
  return `1!${encoded.length}!${encoded}`;
};

/** One page; `next` is the row key the service says to continue from. */
function page(rows: object[], next?: string): Reply {
  return {
    status: 200,
    body: { value: rows },
    headers: next
      ? {
          "x-ms-continuation-NextPartitionKey": marker("apikey"),
          "x-ms-continuation-NextRowKey": marker(next),
        }
      : {},
  };
}

function scanner(replies: Reply[]) {
  const offline = offlineTableClient((_, index) => {
    const reply = replies[index];
    if (!reply) throw new Error(`unexpected request ${index}`);
    return reply;
  });
  // No cast: the installed TableClient must satisfy the adapter's type.
  const client: InventoryTableClient = offline.client;
  return { client, requests: offline.requests };
}

const query = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("key Table inventory (#218)", () => {
  it("pages through the partition with the SDK's continuation", async () => {
    const { client, requests } = scanner([
      page([row(id("a")), row(id("b"))], id("c")),
      page([], id("c")),
      page([row(id("c"))]),
    ]);
    const result = await scanKeyInventory(client, {
      bounds: { pageSize: 2 },
      now: NOW,
    });

    expect(result).toMatchObject({
      coverage: "complete",
      stopped: "exhausted",
      continuation: null,
      pages: 3,
    });
    expect(result.entries.map((entry) => entry.keyId)).toEqual([
      id("a"),
      id("b"),
      id("c"),
    ]);
    expect(requests.map((request) => query(request.url))).toEqual([
      { $filter: "PartitionKey eq 'apikey'", $top: "2" },
      {
        $filter: "PartitionKey eq 'apikey'",
        $top: "2",
        NextPartitionKey: marker("apikey"),
        NextRowKey: marker(id("c")),
      },
      {
        $filter: "PartitionKey eq 'apikey'",
        $top: "2",
        NextPartitionKey: marker("apikey"),
        NextRowKey: marker(id("c")),
      },
    ]);
    // Only the table was read: every request is a GET.
    expect(new Set(requests.map((request) => request.method))).toEqual(
      new Set(["GET"]),
    );
    const text = JSON.stringify(result);
    expect(
      Object.entries(SENTINELS)
        .filter(([, value]) => text.includes(value))
        .map(([name]) => name),
    ).toEqual([]);
  });

  it("classifies each record's shape without trusting it", () => {
    const shape = (entity: Record<string, unknown>) =>
      classifyEntity(entity, NOW);
    const fromRow = (fields: Record<string, unknown> = {}) => {
      const { PartitionKey, RowKey, ...rest } = row(id("a"), fields);
      return { partitionKey: PartitionKey, rowKey: RowKey, ...rest };
    };

    expect(shape(fromRow())).toEqual({
      keyId: id("a"),
      shape: "credential",
      revoked: false,
      expired: false,
      attributed: true,
      playground: false,
    });
    expect(
      shape(
        fromRow({
          expires_at: "2026-09-25T11:00:00.000000+00:00",
          scopes: "asr,mode_mt,speakers_2,surface_playground",
          project_id: null,
        }),
      ),
    ).toMatchObject({ expired: true, playground: true, attributed: false });
    // What a Merge revoke leaves on a row that never held a credential.
    expect(
      shape({
        partitionKey: "apikey",
        rowKey: id("a"),
        revoked_at: "2026-09-02T00:00:00.000000+00:00",
      }),
    ).toMatchObject({ shape: "partial_tombstone", revoked: true });
    expect(shape(fromRow({ key_id: id("b") })).shape).toBe("malformed");
    // The worker could not parse either stamp, so the key cannot authenticate.
    expect(shape(fromRow({ created_at: "2026-09-01T00:00:00Z" })).shape).toBe(
      "malformed",
    );
    expect(shape(fromRow({ expires_at: "tomorrow" })).shape).toBe("malformed");
    expect(shape(fromRow({ salt: "not-hex" })).shape).toBe("malformed");
    expect(shape(fromRow({ digest: undefined })).shape).toBe("malformed");
    expect(
      shape({ ...fromRow(), rowKey: "<script>not a key id" }),
    ).toMatchObject({ keyId: null, shape: "malformed" });
  });

  it("stops at the entry bound and resumes where it stopped", async () => {
    const first = scanner([
      page([row(id("a")), row(id("b"))], id("c")),
      page([row(id("c"))], id("d")),
    ]);
    const stopped = await scanKeyInventory(first.client, {
      bounds: { pageSize: 2, maxEntries: 3 },
    });
    expect(stopped).toMatchObject({ stopped: "entries", coverage: "partial" });
    expect(stopped.entries).toHaveLength(3);
    // The last request asked only for the one row that fitted.
    expect(query(first.requests[1]!.url).$top).toBe("1");

    const resumed = scanner([page([row(id("d"))])]);
    const rest = await scanKeyInventory(resumed.client, {
      continuation: stopped.continuation,
    });
    expect(query(resumed.requests[0]!.url).NextRowKey).toBe(marker(id("d")));
    expect(rest).toMatchObject({ coverage: "complete", continuation: null });
    expect(rest.entries.map((entry) => entry.keyId)).toEqual([id("d")]);
  });

  it("drops a page that would pass the byte bound, to be read again", async () => {
    const one = Buffer.byteLength(JSON.stringify([row(id("a"))]));
    const { client } = scanner([
      page([row(id("a"))], id("b")),
      page([row(id("b")), row(id("c"))], id("d")),
    ]);
    const result = await scanKeyInventory(client, {
      bounds: { maxBytes: one * 2 },
    });

    expect(result).toMatchObject({ stopped: "bytes", coverage: "partial" });
    expect(result.entries.map((entry) => entry.keyId)).toEqual([id("a")]);
    // Resuming asks for the dropped page again, not the one after it.
    expect(
      JSON.parse(Buffer.from(result.continuation!, "base64").toString()),
    ).toEqual({
      nextPartitionKey: marker("apikey"),
      nextRowKey: marker(id("b")),
    });

    // A page larger than the $top asked for is not trusted to fit either.
    const oversized = scanner([
      page([row(id("a")), row(id("b")), row(id("c"))], id("d")),
    ]);
    expect(
      await scanKeyInventory(oversized.client, { bounds: { maxEntries: 2 } }),
    ).toMatchObject({ stopped: "entries", entries: [], continuation: null });

    // A first page over the bound makes no progress and claims no coverage.
    const tight = scanner([page([row(id("a"))])]);
    expect(
      await scanKeyInventory(tight.client, { bounds: { maxBytes: 10 } }),
    ).toMatchObject({
      stopped: "bytes",
      coverage: "partial",
      continuation: null,
      entries: [],
    });
  });

  it("reports a failed page as partial, with only its class", async () => {
    const { client } = scanner([
      page([row(id("a"))], id("b")),
      {
        status: 503,
        body: tableError("ServerBusy", JSON.stringify(SENTINELS)),
      },
    ]);
    const result = await scanKeyInventory(client);

    expect(result).toMatchObject({
      stopped: "error",
      coverage: "partial",
      error: { class: "service_unavailable", status: 503 },
    });
    expect(result.entries).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(SENTINELS.digest);
  });

  it("stops a stalled page at the deadline or when cancelled", async () => {
    // The second page never answers until its request is aborted.
    const stalled = () =>
      offlineTableClient((request, index) =>
        index === 0
          ? page([row(id("a"))], id("b"))
          : new Promise<Reply>((_, reject) =>
              request.abortSignal?.addEventListener("abort", () =>
                reject(
                  Object.assign(new Error("aborted"), { name: "AbortError" }),
                ),
              ),
            ),
      );

    const timed = await scanKeyInventory(stalled().client, {
      bounds: { deadlineMs: 50 },
    });
    expect(timed).toMatchObject({ stopped: "deadline", coverage: "partial" });
    expect(timed.entries).toHaveLength(1);

    const controller = new AbortController();
    const offline = stalled();
    const scan = scanKeyInventory(offline.client, {
      signal: controller.signal,
    });
    while (offline.requests.length < 2) await new Promise((r) => setTimeout(r));
    controller.abort();
    const cancelled = await scan;
    expect(cancelled).toMatchObject({ stopped: "cancelled" });
    // Both resume at the page that was cut off.
    expect(cancelled.continuation).toBe(timed.continuation);
    expect(cancelled.continuation).not.toBeNull();
  });

  it("ends a run of empty pages at the deadline", async () => {
    const { client } = offlineTableClient(() => page([], id("a")));
    const result = await scanKeyInventory(client, {
      bounds: { deadlineMs: 30 },
    });
    expect(result).toMatchObject({ stopped: "deadline", coverage: "partial" });
    expect(result.pages).toBeGreaterThan(0);
  });

  it("refuses a lost or corrupted continuation without a request", async () => {
    const blank = Buffer.from(
      JSON.stringify({ nextPartitionKey: "", nextRowKey: marker(id("a")) }),
    ).toString("base64");
    for (const token of ["not base64 json", "e30=", "x".repeat(4096), blank]) {
      const { client, requests } = scanner([]);
      expect(
        await scanKeyInventory(client, { continuation: token }),
      ).toMatchObject({
        stopped: "invalid_continuation",
        coverage: "partial",
        continuation: null,
      });
      expect(requests).toEqual([]);
    }
  });

  it("clamps requested bounds to the hard ceilings", async () => {
    const { client, requests } = scanner([page([])]);
    await scanKeyInventory(client, {
      bounds: { pageSize: 50_000, maxEntries: -1 },
    });
    expect(query(requests[0]!.url).$top).toBe("1000");
  });
});
