import { describe, expect, it } from "vitest";
import {
  apiKeys,
  organizations,
  playgroundGrants,
  projects,
} from "@/db/schema";
import type { InventoryTableClient } from "@/lib/keystore/inventory";
import { checkDatabaseKeys } from "@/lib/keystore/reconcile";
import { freshDb } from "./helpers/db";
import { offlineTableClient, type Reply } from "./helpers/table-transport";

const NOW = new Date("2026-09-26T12:00:00Z");
const LATER = new Date("2026-09-26T13:00:00Z");
const EARLIER = new Date("2026-09-26T11:00:00Z");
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

async function seed() {
  const { db } = await freshDb();
  const [organization] = await db
    .insert(organizations)
    .values({ name: "Personal", slug: "reconcile" })
    .returning();
  if (!organization) throw new Error("seed organization");
  const [project] = await db
    .insert(projects)
    .values({ organizationId: organization.id, name: "Default", slug: "d" })
    .returning();
  if (!project) throw new Error("seed project");
  const key = (keyId: string, revokedAt: Date | null = null) => ({
    keyId,
    projectId: project.id,
    label: "k",
    salt: "00".repeat(16),
    digest: "00".repeat(32),
    createdAt: new Date("2026-09-01T00:00:00Z"),
    revokedAt,
  });
  const grant = (keyId: string, state: string, expiresAt: Date | null) => ({
    keyId,
    provider: "github",
    providerAccountId: "1",
    state,
    expiresAt,
  });
  return { db, key, grant };
}

describe("database keys against the key store (#218)", () => {
  it("reports live database keys the store lacks and revocations it missed", async () => {
    const { db, key, grant } = await seed();
    await db.insert(apiKeys).values([
      key(id("a")), // live, stored: fine
      key(id("b")), // live, absent from the store
      key(id("c")), // live, only a revocation tombstone in the store
      key(id("d"), EARLIER), // revoked, store still accepts it
      key(id("e"), EARLIER), // revoked in both
      key(id("f"), EARLIER), // revoked, absent from the store: nothing live
    ]);
    const grants = [
      grant(id("g"), "active", LATER), // live, stored: fine
      grant(id("h"), "active", LATER), // live, absent
      grant(id("i"), "pending", LATER), // may be mid-publication
      grant(id("j"), "active", EARLIER), // expired
      grant(id("k"), "active", null), // no expiry counts as past
      grant(id("l"), "settled", LATER),
      grant(id("n"), "active", LATER), // revoked, store still accepts it
    ];
    await db.insert(playgroundGrants).values(grants);
    // The token route writes an `api_keys` row beside every grant.
    await db
      .insert(apiKeys)
      .values(
        grants.map((g) => key(g.keyId, g.keyId === id("n") ? EARLIER : null)),
      );
    const client = table([
      page([
        row(id("a")),
        tombstone(id("c")),
        row(id("d"), { expires_at: "2026-09-26T11:30:00.000000+00:00" }),
        row(id("e"), { revoked_at: "2026-09-26T10:00:00.000000+00:00" }),
        row(id("g"), { scopes: "surface_playground" }),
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
      pendingGrants: 1,
    });
  });

  it("claims nothing missing from a scan that did not reach the end", async () => {
    const { db, key } = await seed();
    await db.insert(apiKeys).values([key(id("b")), key(id("d"), EARLIER)]);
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
    const { db, key } = await seed();
    // Issued after the scan had already passed its row: the store has it,
    // the scan did not see it, and it must not read as missing.
    const client = table([page([])], async () => {
      await db.insert(apiKeys).values(key(id("m")));
    });

    expect(await checkDatabaseKeys(client, { now: NOW })).toMatchObject({
      coverage: "complete",
      missing: [],
    });
  });
});
