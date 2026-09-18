import { sql } from "drizzle-orm";
import journal from "../../drizzle/meta/_journal.json";
import { getDb, type Db } from "@/db/client";
import { describeError } from "@/lib/errors";

/**
 * Whether the database this deployment talks to has the migrations the code
 * was built against (#199).
 *
 * #198: production ran migrations `0000`–`0005` while the deployed code was
 * built against `0012`, and every gate stayed green — the tests build a fresh
 * database and apply every migration, the build never connects, and the health
 * route said `ok` without asking anything. The gap was invisible until a user
 * pressed a button.
 *
 * Only one direction is dangerous. A database ahead of the code is the normal
 * order for an additive deploy: the migration lands, then the code that uses
 * it. Code ahead of the database is the outage.
 */
export type SchemaLevel =
  | { state: "level" | "ahead"; expected: number; applied: number }
  | { state: "behind"; expected: number; applied: number; missing: string[] }
  | { state: "unknown"; reason: string };

/**
 * Drizzle's migrator records one row per applied migration, stamped with the
 * journal's `when` value for that migration, so the journal committed beside
 * the code is the full expectation and needs no separate mechanism.
 */
const MIGRATIONS_TABLE = sql`drizzle.__drizzle_migrations`;

// The route this serves is public and unauthenticated, so a caller must not be
// able to turn it into a query generator. The level only changes when a
// migration is applied, so a short cache costs nothing and bounds the load.
const CACHE_MS = 10_000;
let cached: { level: SchemaLevel; at: number } | undefined;

export function resetSchemaLevelCacheForTests() {
  cached = undefined;
}

export async function schemaLevel(db: Db = getDb()): Promise<SchemaLevel> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.level;
  const level = await readSchemaLevel(db);
  cached = { level, at: Date.now() };
  return level;
}

async function readSchemaLevel(db: Db): Promise<SchemaLevel> {
  const expected = journal.entries;
  let applied: Set<number>;
  try {
    // `Db` is the query surface shared by the node-postgres and PGlite
    // clients, and its `execute` is untyped; both return `rows`.
    const result = (await db.execute(
      sql`select created_at from ${MIGRATIONS_TABLE}`,
    )) as { rows: Array<{ created_at: string | number }> };
    applied = new Set(result.rows.map((row) => Number(row.created_at)));
  } catch (error) {
    // The check must never take the site down, so a database that cannot be
    // read reports "unknown" rather than failing. The reason is logged, not
    // returned: this route is public and a driver message names the host.
    console.error("schema level check failed", describeError(error));
    return {
      state: "unknown",
      reason: "the applied migrations could not be read",
    };
  }
  const missing = expected
    .filter((entry) => !applied.has(entry.when))
    .map((entry) => entry.tag);
  if (missing.length > 0)
    return {
      state: "behind",
      expected: expected.length,
      applied: applied.size,
      missing,
    };
  return {
    state: applied.size > expected.length ? "ahead" : "level",
    expected: expected.length,
    applied: applied.size,
  };
}
