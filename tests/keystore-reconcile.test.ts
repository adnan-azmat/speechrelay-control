import { describe, expect, it } from "vitest";
import { keyProjections } from "@/db/schema";
import type { InventoryTableClient } from "@/lib/keystore/inventory";
import { checkDatabaseKeys } from "@/lib/keystore/reconcile";
import { freshDb } from "./helpers/db";
import { offlineTableClient, type Reply } from "./helpers/table-transport";

const NOW = new Date("2026-09-26T12:00:00Z");
const id = (letter: string) => letter.repeat(16);

/** A credential row as Azure Table stores it. */
function row(keyId: string, fields: Record<string, unknown> = {}) {
  return {
    PartitionKey: "apikey",
    RowKey: keyId,
    key_id: keyId,
    label: "k",
    created_at: "2026-09-01T00:00:00.000000+00:00",
    revoked_at: null,
    salt: "00".repeat(16),
    digest: "00".repeat(32),
    project_id: "p",
    scopes: "",
    expires_at: null,
    ...fields,
  };
}

const tombstone = (keyId: string) => ({
  PartitionKey: "apikey",
  RowKey: keyId,
  revoked_at: "2026-09-02T00:00:00.000000+00:00",
});

function table(
  replies: Reply[],
  onRequest: (index: number) => Promise<void> | void = () => {},
) {
  const offline = offlineTableClient(async (_, index) => {
    await onRequest(index);
    const reply = replies[index];
    if (!reply) throw new Error(`unexpected request ${index}`);
    return reply;
  });
  const client: InventoryTableClient = offline.client;
  return client;
}

const page = (rows: object[]): Reply => ({
  status: 200,
  body: { value: rows },
});

const STAMP = "2026-09-26T11:00:00.000000+00:00";

/** A `key_projections` row; the fence is what the check reads (#217). */
function projection(
  keyId: string,
  surface: "api" | "playground",
  state: "prepared" | "active" | "revoke_pending" | "revoked",
) {
  const revoking = state === "revoke_pending" || state === "revoked";
  return { keyId, surface, state, revokeStamp: revoking ? STAMP : null };
}

describe("database keys against the key store (#218)", () => {
  it("reports live database keys the store lacks and revocations it missed", async () => {
    const { db } = await freshDb();
    await db.insert(keyProjections).values([
      projection(id("a"), "api", "active"), // stored: fine
      projection(id("b"), "api", "active"), // absent from the store
      projection(id("c"), "api", "active"), // only a revocation tombstone
      projection(id("d"), "api", "revoked"), // store still accepts it
      projection(id("e"), "api", "revoked"), // revoked in both
      projection(id("f"), "api", "revoked"), // absent: nothing live
      projection(id("g"), "playground", "active"), // stored: fine
      projection(id("h"), "playground", "active"), // absent
      projection(id("i"), "playground", "prepared"), // mid-publication
      projection(id("j"), "api", "revoke_pending"), // store still accepts it
      projection(id("n"), "playground", "revoked"), // store still accepts it
    ]);
    const client = table([
      page([
        row(id("a")),
        tombstone(id("c")),
        row(id("d"), { expires_at: "2026-09-26T11:30:00.000000+00:00" }),
        row(id("e"), { revoked_at: "2026-09-26T10:00:00.000000+00:00" }),
        row(id("g"), { scopes: "surface_playground" }),
        row(id("j")),
        row(id("n"), { scopes: "surface_playground" }),
      ]),
    ]);

    expect(await checkDatabaseKeys(client, { now: NOW })).toEqual({
      coverage: "complete",
      missing: [
        { keyId: id("b"), surface: "api", store: "absent" },
        { keyId: id("c"), surface: "api", store: "partial_tombstone" },
        { keyId: id("h"), surface: "playground", store: "absent" },
      ],
      drift: [
        { keyId: id("d"), surface: "api", expired: true },
        { keyId: id("n"), surface: "playground", expired: false },
      ],
      inFlight: 2,
    });
  });

  it("claims nothing missing from a scan that did not reach the end", async () => {
    const { db } = await freshDb();
    await db
      .insert(keyProjections)
      .values([
        projection(id("b"), "api", "active"),
        projection(id("d"), "api", "revoked"),
      ]);
    const client = table([
      {
        status: 200,
        body: { value: [row(id("a"))] },
        headers: {
          "x-ms-continuation-NextPartitionKey": "apikey",
          "x-ms-continuation-NextRowKey": id("c"),
        },
      },
      { status: 503, body: {} },
    ]);

    expect(await checkDatabaseKeys(client, { now: NOW })).toMatchObject({
      coverage: "partial",
      missing: "unknown",
      drift: "unknown",
      stopped: "error",
    });
  });

  it("does not report a key committed while the scan was running", async () => {
    const { db } = await freshDb();
    // Activated after the scan had already passed its row: the store has it,
    // the scan did not see it, and it must not read as missing.
    const client = table([page([])], async () => {
      await db
        .insert(keyProjections)
        .values(projection(id("m"), "playground", "active"));
    });

    expect(await checkDatabaseKeys(client, { now: NOW })).toMatchObject({
      coverage: "complete",
      missing: [],
    });
  });
});
