import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Adapter } from "next-auth/adapters";
import { and, eq, ne, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accounts, sessions, users } from "@/db/schema";
import { provisionUser } from "./provision";

/*
 * A test-only sign-in for agents' signed-in checks on production (#238, owner
 * decision 2026-09-24). It is off unless TEST_LOGIN_SECRET is set, and it can
 * only ever sign in one of the fixed users below.
 *
 * Each user is found by a fixed id, never by email, so no request value can
 * choose whose session is created; a request only picks one of these two. Their
 * emails are on the reserved `.invalid` domain, which no OAuth provider can
 * verify, and each one's only linked account uses a provider Auth.js does not
 * know, so neither this route nor an OAuth sign-in can join a test identity to
 * a real person's account. The linked account also gives each its own
 * playground ledger row (`resolvePlaygroundAccount`).
 */
export type TestUser = {
  id: string;
  email: string;
  name: string;
  provider: string;
  providerAccountId: string;
};

export const TEST_USER = {
  id: "test-login-user",
  email: "test-login@speechrelay.invalid",
  name: "Test user",
  provider: "test-login",
  providerAccountId: "test-login-user",
} as const satisfies TestUser;

// The first user is on PLAYGROUND_UNLIMITED_ACCOUNTS, so its tokens carry no
// quota. This one must never be added there: it exists so allowance limits
// can be checked live (#244, owner decision 2026-09-25).
export const LIMITED_TEST_USER = {
  id: "test-login-limited",
  email: "test-login-limited@speechrelay.invalid",
  name: "Limited test user",
  provider: "test-login",
  providerAccountId: "test-login-limited",
} as const satisfies TestUser;

const TEST_USER_IDS = new Set<string>([TEST_USER.id, LIMITED_TEST_USER.id]);

/** The user a `?user=` value names: none is the first user, "limited" the second. */
export function testUserFor(selector: string | null): TestUser | null {
  if (selector === null) return TEST_USER;
  if (selector === "limited") return LIMITED_TEST_USER;
  return null;
}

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
 * call deletes that user's earlier sessions, so at most one per user is live.
 */
export async function createTestSession(user: TestUser, now = new Date()) {
  const db = getDb();
  await db
    .insert(users)
    .values({ id: user.id, email: user.email, name: user.name })
    .onConflictDoNothing({ target: users.id });
  await db
    .insert(accounts)
    .values({
      userId: user.id,
      type: "oauth",
      provider: user.provider,
      providerAccountId: user.providerAccountId,
    })
    .onConflictDoNothing();

  // Refuse rather than sign in if the row with this id is not the test user
  // or has gained any other linked account.
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, user.id));
  const [other] = await db
    .select({ provider: accounts.provider })
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, user.id),
        or(
          ne(accounts.provider, user.provider),
          ne(accounts.providerAccountId, user.providerAccountId),
        ),
      ),
    )
    .limit(1);
  const [own] = await db
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(
      and(
        eq(accounts.provider, user.provider),
        eq(accounts.providerAccountId, user.providerAccountId),
      ),
    );
  if (row?.email !== user.email || other || own?.userId !== user.id)
    throw new Error("test user is not isolated");

  await provisionUser({ id: user.id, email: user.email });

  const sessionToken = randomBytes(32).toString("hex");
  const expires = new Date(now.getTime() + TEST_SESSION_SECONDS * 1000);
  await db.transaction(async (tx) => {
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx
      .insert(sessions)
      .values({ sessionToken, userId: user.id, expires });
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
      if (row && TEST_USER_IDS.has(row.userId)) return null;
      return update(session);
    },
  };
}
