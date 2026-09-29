import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { accounts, playgroundGrants, storedSessions, users } from "@/db/schema";
import { MAX_SCAN_PAGES, syncSessionsForUser } from "@/lib/session-sync";
import { BlobStore } from "./helpers/blob-store";
import { freshDb } from "./helpers/db";

// History's per-request page cap against the number of keys an account has:
// three tiers for every grant in the last 90 days (#269). Measured before the
// fix: from ten due keys (four grants) every view after the 60 s cooldown was
// `partial`, for good. Fixture evidence on PGlite and the in-memory store.

async function account(grants: number) {
  const { db } = await freshDb();
  await db.insert(users).values({ id: "user-a", email: "a@example.test" });
  await db.insert(accounts).values({
    userId: "user-a",
    type: "oauth",
    provider: "github",
    providerAccountId: "account-a",
  });
  // One grant a minute, oldest first, as a busy account collects them.
  const start = Date.now() - grants * 60_000;
  for (let index = 0; index < grants; index += 1)
    await db.insert(playgroundGrants).values({
      keyId: `key-${index}`,
      provider: "github",
      providerAccountId: "account-a",
      grantedAt: new Date(start + index * 60_000),
    });
  return db;
}

type Db = Awaited<ReturnType<typeof account>>;

const sync = (store: BlobStore) => syncSessionsForUser("user-a", store);

async function listEveryKey(store: BlobStore) {
  for (let view = 0; view < 20; view += 1)
    if ((await sync(store)).status === "complete") return;
  throw new Error("history never completed");
}

const cooldownPassed = (db: Db) =>
  db.execute(
    sql`update content_scan_progress set next_scan_at = clock_timestamp() - interval '1 minute'`,
  );

describe("history past the page cap (#269)", () => {
  it("stays complete once every key has been listed", async () => {
    const db = await account(4);
    expect(4 * 3).toBeGreaterThan(MAX_SCAN_PAGES);
    const store = new BlobStore();
    await listEveryKey(store);
    for (let view = 0; view < 3; view += 1) {
      await cooldownPassed(db);
      expect((await sync(store)).status).toBe("complete");
    }
  });

  it("still finds a new session under the newest grant on the first view", async () => {
    const db = await account(30);
    const store = new BlobStore();
    await listEveryKey(store);
    const manifest = (
      JSON.parse(
        readFileSync(
          join(process.cwd(), "contracts", "v1", "speechrelay-contracts.json"),
          "utf8",
        ),
      ) as { examples: { stored_playground_manifest: Record<string, unknown> } }
    ).examples.stored_playground_manifest;
    const started = new Date().toISOString();
    store.blobs.set(
      "content/v1/30d/key-29/new-session/manifest.json",
      JSON.stringify({
        ...manifest,
        session_id: "new-session",
        key_id: "key-29",
        started_utc: started,
        ended_utc: started,
      }),
    );
    store.blobs.set(
      "content/v1/30d/key-29/new-session/transcript.jsonl",
      '{"type":"transcript.final","speaker":"speaker_0","text":"hi"}\n',
    );
    await cooldownPassed(db);
    expect(await sync(store)).toMatchObject({
      status: "complete",
      inserted: 1,
    });
    const rows = await db
      .select({ id: storedSessions.sessionId })
      .from(storedSessions);
    expect(rows.map((row) => row.id)).toEqual(["new-session"]);
  });
});
