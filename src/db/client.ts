import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { classifyFailure } from "@/lib/errors";
import * as schema from "./schema";
/** Shared query surface implemented by both node-postgres and PGlite Drizzle clients. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
let override: Db | undefined;
export function setDbForTests(db: Db | undefined) {
  override = db;
}
// One pool per process (#285): a pool per call meant each pool's `max` capped
// nothing process-wide. It lives on globalThis so a dev-server module reload
// reuses it instead of leaving the old pool's connections open.
const shared = globalThis as { speechrelayDb?: Db };
export function getDb(): Db {
  if (override) return override;
  if (shared.speechrelayDb) return shared.speechrelayDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  // Constructing a pool opens no connection, so a build never connects.
  const pool = new Pool({ connectionString: url });
  // An idle connection the server drops is an `error` event on the pool, and
  // an unhandled one would crash the process now that the pool outlives a
  // request. The pool discards that client; log the class only.
  pool.on("error", (error) => {
    console.error("database pool: idle client error", classifyFailure(error));
  });
  shared.speechrelayDb = drizzle(pool, { schema });
  return shared.speechrelayDb;
}
