import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import * as schema from "@/db/schema";
import { setDbForTests } from "@/db/client";
/** A database with every migration applied, or only those before `before`. */
export async function freshDb(options: { before?: string } = {}) {
  const client = new PGlite();
  const journal = JSON.parse(
    await readFile(
      resolve(process.cwd(), "drizzle/meta/_journal.json"),
      "utf8",
    ),
  ) as { entries: Array<{ tag: string }> };
  for (const entry of journal.entries) {
    if (entry.tag === options.before) break;
    const sql = await readFile(
      resolve(process.cwd(), "drizzle", `${entry.tag}.sql`),
      "utf8",
    );
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) await client.exec(statement);
    }
  }
  const db = drizzle(client, { schema });
  setDbForTests(db);
  return { client, db };
}
