import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  apiKeys,
  organizations,
  playgroundGrants,
  projects,
} from "@/db/schema";
import { attributeInventory } from "@/lib/keystore/attribution";
import type { InventoryEntry } from "@/lib/keystore/inventory";
import { freshDb } from "./helpers/db";

const id = (letter: string) => letter.repeat(16);

function entry(
  keyId: string | null,
  fields: Partial<InventoryEntry> = {},
): InventoryEntry {
  return {
    keyId,
    shape: "credential",
    revoked: false,
    expired: false,
    attributed: true,
    playground: false,
    ...fields,
  };
}

async function seed() {
  const { db } = await freshDb();
  const [organization] = await db
    .insert(organizations)
    .values({ name: "Personal", slug: "attribution" })
    .returning();
  if (!organization) throw new Error("seed organization");
  const [kept, deleted] = await db
    .insert(projects)
    .values([
      { organizationId: organization.id, name: "Kept", slug: "kept" },
      { organizationId: organization.id, name: "Deleted", slug: "deleted" },
    ])
    .returning();
  if (!kept || !deleted) throw new Error("seed projects");
  const key = (keyId: string, projectId: string) => ({
    keyId,
    projectId,
    label: "k",
    salt: "00".repeat(16),
    digest: "00".repeat(32),
    createdAt: new Date("2026-09-01T00:00:00Z"),
  });
  // A playground token has an `api_keys` row as well as its grant.
  await db
    .insert(apiKeys)
    .values([
      key(id("a"), kept.id),
      key(id("b"), deleted.id),
      key(id("c"), kept.id),
    ]);
  await db.insert(playgroundGrants).values({
    keyId: id("c"),
    provider: "github",
    providerAccountId: "1",
  });
  // Deleting a project cascades to its key rows, while the store keeps the
  // record: the orphan an account or project deletion can leave behind.
  await db.delete(projects).where(eq(projects.id, deleted.id));
}

describe("key inventory attribution (#218)", () => {
  it("counts a record as known only from a key row, never from its project claim", async () => {
    await seed();
    const result = await attributeInventory({
      coverage: "complete",
      entries: [
        entry(id("a")),
        entry(id("b")),
        entry(id("c"), { playground: true }),
        entry(id("d"), { attributed: false }),
        entry(null, { shape: "malformed" }),
        entry(id("e"), { shape: "partial_tombstone", attributed: false }),
      ],
    });

    expect(result.entries.map((e) => [e.keyId, e.attribution])).toEqual([
      [id("a"), "known_api"],
      [id("b"), "project_orphan"],
      [id("c"), "known_playground"],
      [id("d"), "unmanaged"],
      [null, "project_orphan"],
      [id("e"), "unmanaged"],
    ]);
    expect(result.counts).toEqual({
      known_api: 1,
      known_playground: 1,
      project_orphan: 2,
      unmanaged: 2,
    });
  });

  it("keeps a partial scan partial and answers for an empty page", async () => {
    await seed();
    expect(
      await attributeInventory({ coverage: "partial", entries: [] }),
    ).toEqual({
      coverage: "partial",
      entries: [],
      counts: {
        known_api: 0,
        known_playground: 0,
        project_orphan: 0,
        unmanaged: 0,
      },
    });
  });
});
