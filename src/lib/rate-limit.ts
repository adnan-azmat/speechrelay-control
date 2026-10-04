import { createHash } from "node:crypto";
import { and, count, eq, gte, lte, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rateLimitHits, rateLimitSalt } from "@/db/schema";

export type RateLimitBucket = "waitlist" | "playground_attempts" | "test_login";
export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };

const limits: Record<RateLimitBucket, number> = {
  waitlist: 5,
  playground_attempts: 30,
  test_login: 10,
};
const WINDOW_SECONDS = 60 * 60;

let cachedSalt: string | undefined;

async function getSalt() {
  if (cachedSalt) return cachedSalt;

  // The database seeds this once so no omitted environment setting can make the
  // limiter either identify callers directly or silently stop limiting them.
  const [row] = await getDb().select().from(rateLimitSalt);
  if (!row) throw new Error("rate_limit_salt is missing");
  cachedSalt = row.salt;
  return cachedSalt;
}

export function clientAddress(request: Request): string | null {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    null
  );
}

export async function takeRateLimit(
  bucket: RateLimitBucket,
  address: string | null,
): Promise<RateLimitResult> {
  if (!address) {
    // Vercel always supplies an address header; without one, this is a host or
    // configuration failure, and an unauthenticated write has no safe fallback gate.
    console.error("rate_limit.client_address_missing");
    return { allowed: false, retryAfterSeconds: WINDOW_SECONDS };
  }

  const salt = await getSalt();
  // Bucketing the hash prevents this table from correlating one caller across features.
  const clientHash = createHash("sha256")
    .update(`${salt}:${bucket}:${address}`)
    .digest("hex");
  const db = getDb();

  return db.transaction(async (tx) => {
    // Without this, two requests for the last slot both count before either
    // inserts, and both are allowed (#286). There may be no row to lock, so the
    // lock is on the bucket's hash, which serialises only this caller's own
    // requests. A hash collision only makes two callers share a queue.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`rate_limit:${bucket}:${clientHash}`}, 0))`,
    );
    // Retention happens on every write because a scheduled purge could stop while
    // identifying-adjacent rows remain past the one-hour retention promise.
    await tx
      .delete(rateLimitHits)
      .where(
        lte(
          rateLimitHits.createdAt,
          sql`now() - ${WINDOW_SECONDS} * interval '1 second'`,
        ),
      );
    const [current] = await tx
      .select({
        count: count(),
        oldestAgeSeconds: sql<
          number | null
        >`extract(epoch from now() - min(${rateLimitHits.createdAt}))`,
      })
      .from(rateLimitHits)
      .where(
        and(
          eq(rateLimitHits.bucket, bucket),
          eq(rateLimitHits.clientHash, clientHash),
          // Deliberately redundant with retention so the window survives moving the delete.
          gte(
            rateLimitHits.createdAt,
            sql`now() - ${WINDOW_SECONDS} * interval '1 second'`,
          ),
        ),
      );
    if (!current) throw new Error("rate limit count query returned no row");
    const hitCount = Number(current.count);

    if (hitCount >= limits[bucket]) {
      if (current.oldestAgeSeconds === null) {
        throw new Error("rate limit count query has no oldest hit");
      }
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil(WINDOW_SECONDS - Number(current.oldestAgeSeconds)),
        ),
      };
    }

    await tx.insert(rateLimitHits).values({ bucket, clientHash });
    return { allowed: true, retryAfterSeconds: 0 };
  });
}
