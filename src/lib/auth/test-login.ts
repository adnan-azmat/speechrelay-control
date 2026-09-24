import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Adapter } from "next-auth/adapters";
import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accounts, sessions, users } from "@/db/schema";
import { provisionUser } from "./provision";

/*
 * A test-only sign-in for agents' signed-in checks on production (#238, owner
 * decision 2026-09-24). It is off unless TEST_LOGIN_SECRET is set, and it can
 * only ever sign in the one user below.
 *
 * The user is found by a fixed id, never by email, so no request value can
 * choose whose session is created. Its email is on the reserved `.invalid`
 * domain, which no OAuth provider can verify, and its only linked account uses
 * a provider Auth.js does not know, so neither this route nor an OAuth sign-in
 * can join the test identity to a real person's account. The linked account
 * also gives it its own playground ledger row (`resolvePlaygroundAccount`).
 */
export const TEST_USER = {
  id: "test-login-user",
  email: "test-login@speechrelay.invalid",
  name: "Test user",
  provider: "test-login",
  providerAccountId: "test-login-user",
} as const;

// Short enough that a leaked cookie is soon useless, long enough for one
// checklist run with the fleet up.
export const TEST_SESSION_SECONDS = 60 * 60;

// A shorter secret is treated as unset, so a placeholder cannot switch it on.
const MIN_SECRET_LENGTH = 32;

export function testLoginSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const secret = env.TEST_LOGIN_SECRET;
  return secret && secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

export function secretMatches(header: string | null, secret: string): boolean {
  if (!header) return false;
  // Hashing both sides gives equal-length inputs, so neither an early length
  // check nor timingSafeEqual's length throw can reveal the secret's length.
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Creates the test user on first use and returns a fresh session token. Each
 * call deletes the test user's earlier sessions, so at most one is ever live.
 */
export async function createTestSession(now = new Date()) {
  const db = getDb();
  await db
    .insert(users)
    .values({ id: TEST_USER.id, email: TEST_USER.email, name: TEST_USER.name })
    .onConflictDoNothing({ target: users.id });
  await db
    .insert(accounts)
    .values({
      userId: TEST_USER.id,
      type: "oauth",
      provider: TEST_USER.provider,
      providerAccountId: TEST_USER.providerAccountId,
    })
    .onConflictDoNothing();

  // Refuse rather than sign in if the row with this id is not the test user
  // or has gained any other linked account.
  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, TEST_USER.id));
  const [other] = await db
    .select({ provider: accounts.provider })
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, TEST_USER.id),
        ne(accounts.provider, TEST_USER.provider),
      ),
    )
    .limit(1);
  const [own] = await db
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(
      and(
        eq(accounts.provider, TEST_USER.provider),
        eq(accounts.providerAccountId, TEST_USER.providerAccountId),
      ),
    );
  if (user?.email !== TEST_USER.email || other || own?.userId !== TEST_USER.id)
    throw new Error("test user is not isolated");

  await provisionUser({ id: TEST_USER.id, email: TEST_USER.email });

  const sessionToken = randomBytes(32).toString("hex");
  const expires = new Date(now.getTime() + TEST_SESSION_SECONDS * 1000);
  await db.transaction(async (tx) => {
    await tx.delete(sessions).where(eq(sessions.userId, TEST_USER.id));
    await tx
      .insert(sessions)
      .values({ sessionToken, userId: TEST_USER.id, expires });
  });
  return { sessionToken, expires };
}

/**
 * Auth.js slides a database session's expiry to its 30-day maxAge on any read
 * once `expires - maxAge + updateAge` has passed, which for a one-hour session
 * is immediately. Without this, the first dashboard load would turn a test
 * session into a 30-day one, so a leaked test cookie would stay valid that long.
 */
export function withFixedTestSessions(adapter: Adapter): Adapter {
  const update = adapter.updateSession;
  if (!update) return adapter;
  return {
    ...adapter,
    updateSession: async (session) => {
      const [row] = await getDb()
        .select({ userId: sessions.userId })
        .from(sessions)
        .where(eq(sessions.sessionToken, session.sessionToken));
      if (row?.userId === TEST_USER.id) return null;
      return update(session);
    },
  };
}
