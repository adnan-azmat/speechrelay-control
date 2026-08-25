import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import * as schema from "@/db/schema";
import { setDbForTests } from "@/db/client";
export async function freshDb() {
  const client = new PGlite();
  const journal = JSON.parse(
    await readFile(
      resolve(process.cwd(), "drizzle/meta/_journal.json"),
      "utf8",
    ),
  ) as { entries: Array<{ tag: string }> };
  for (const entry of journal.entries) {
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
