import { createHash } from "node:crypto";
import { and, count, eq, lte, min, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rateLimitHits, rateLimitSalt } from "@/db/schema";

export type RateLimitBucket = "waitlist" | "playground_attempts";
export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };

const limits: Record<RateLimitBucket, number> = {
  waitlist: 5,
  playground_attempts: 30,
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

export function clientAddress(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  );
}

export async function takeRateLimit(
  bucket: RateLimitBucket,
  address: string,
): Promise<RateLimitResult> {
  const salt = await getSalt();
  // Bucketing the hash prevents this table from correlating one caller across features.
  const clientHash = createHash("sha256")
    .update(`${salt}:${bucket}:${address}`)
    .digest("hex");
  const db = getDb();

  return db.transaction(async (tx) => {
    // Retention happens on every write because a scheduled purge could stop while
    // identifying-adjacent rows remain past the one-hour retention promise.
    await tx
      .delete(rateLimitHits)
      .where(lte(rateLimitHits.createdAt, sql`now() - interval '1 hour'`));
    const [current] = await tx
      .select({ count: count(), oldest: min(rateLimitHits.createdAt) })
      .from(rateLimitHits)
      .where(
        and(
          eq(rateLimitHits.bucket, bucket),
          eq(rateLimitHits.clientHash, clientHash),
        ),
      );
    if (!current) throw new Error("rate limit count query returned no row");
    const hitCount = Number(current.count);

    if (hitCount >= limits[bucket]) {
      const ageSeconds = (Date.now() - current.oldest!.getTime()) / 1000;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(WINDOW_SECONDS - ageSeconds)),
      };
    }

    await tx.insert(rateLimitHits).values({ bucket, clientHash });
    return { allowed: true, retryAfterSeconds: 0 };
  });
}
