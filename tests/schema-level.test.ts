import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { setDbForTests, type Db } from "@/db/client";
import { resetSchemaLevelCacheForTests, schemaLevel } from "@/lib/schema-level";
import { freshDb } from "./helpers/db";

type Journal = { entries: Array<{ tag: string; when: number }> };

let db: Db;
let journal: Journal;

/**
 * The test database is built by replaying every migration, so it has no
 * migrator bookkeeping of its own. These write it, which is the state a
 * production database is in after `drizzle-kit migrate`.
 */
async function recordApplied(entries: Journal["entries"]) {
  await db.execute(sql`create schema if not exists drizzle`);
  await db.execute(
    sql`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`,
  );
  await db.execute(sql`delete from drizzle.__drizzle_migrations`);
  for (const entry of entries)
    await db.execute(
      sql`insert into drizzle.__drizzle_migrations (hash, created_at) values (${entry.tag}, ${entry.when})`,
    );
}

beforeEach(async () => {
  resetSchemaLevelCacheForTests();
  ({ db } = await freshDb());
  journal = JSON.parse(
    await readFile(
      resolve(process.cwd(), "drizzle/meta/_journal.json"),
      "utf8",
    ),
  ) as Journal;
});

afterEach(() => {
  setDbForTests(undefined);
  vi.restoreAllMocks();
});

describe("the applied migration level", () => {
  it("is level when the database has every migration the code expects", async () => {
    await recordApplied(journal.entries);

    expect(await schemaLevel(db)).toEqual({
      state: "level",
      expected: journal.entries.length,
      applied: journal.entries.length,
    });
  });

  // #198: production was on 0005 while the code was built against 0012, and a
  // statement naming a column 0009 adds failed for every user.
  it("names the missing migrations when the database is behind the code", async () => {
    await recordApplied(journal.entries.slice(0, -2));

    expect(await schemaLevel(db)).toEqual({
      state: "behind",
      expected: journal.entries.length,
      applied: journal.entries.length - 2,
      missing: journal.entries.slice(-2).map((entry) => entry.tag),
    });
  });

  // The normal order for an additive deploy: the migration lands first.
  it("is healthy when the database is ahead of the code", async () => {
    await recordApplied([
      ...journal.entries,
      { tag: "9999_a_later_deploy", when: Date.now() },
    ]);

    expect(await schemaLevel(db)).toMatchObject({ state: "ahead" });
  });

  // The route is public, so a caller must not be able to turn each request
  // into a query.
  it("reads the database once for repeated checks", async () => {
    await recordApplied(journal.entries);
    const counting = {
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    } as unknown as Db;

    await schemaLevel(counting);
    await schemaLevel(counting);

    expect(counting.execute).toHaveBeenCalledTimes(1);
  });

  it("reports unknown, and names nothing, when the database cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unreachable = {
      execute: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.1")),
    } as unknown as Db;

    const level = await schemaLevel(unreachable);

    expect(level).toEqual({
      state: "unknown",
      reason: "the applied migrations could not be read",
    });
    expect(JSON.stringify(level)).not.toContain("10.0.0.1");
  });
});

describe("the health route", () => {
  it("answers ok when the database is level", async () => {
    await recordApplied(journal.entries);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "ok",
      schema: { state: "level" },
    });
  });

  it("goes red, and says which migrations are missing, on drift", async () => {
    await recordApplied(journal.entries.slice(0, -1));

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: "degraded",
      schema: {
        state: "behind",
        expected: journal.entries.length,
        applied: journal.entries.length - 1,
        missing: [journal.entries.at(-1)!.tag],
      },
    });
  });
});
