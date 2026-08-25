import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";
/** Shared query surface implemented by both node-postgres and PGlite Drizzle clients. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
let override: Db | undefined;
export function setDbForTests(db: Db | undefined) {
  override = db;
}
export function getDb(): Db {
  if (override) return override;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  return drizzle(new Pool({ connectionString: url }), { schema });
}
