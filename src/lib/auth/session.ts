import { and, eq, gt, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "@/db/client";
import { sessions, users } from "@/db/schema";
export type SessionUser = { id: string; email: string; name: string | null };
export async function lookupSessionUser(
  sessionToken: string,
): Promise<SessionUser | null> {
  const rows = await getDb()
    .select({ id: users.id, email: users.email, name: users.name })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.sessionToken, sessionToken),
        gt(sessions.expires, sql`now()`),
      ),
    );
  return rows[0] ?? null;
}
export async function getSessionUser(
  request: Request,
): Promise<SessionUser | null> {
  const cookies = request.headers.get("cookie") ?? "";
  const match =
    /(?:^|;\s*)(?:authjs\.session-token|__Secure-authjs\.session-token)=([^;]+)/.exec(
      cookies,
    );
  if (!match?.[1]) return null;
  let sessionToken: string;
  try {
    sessionToken = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return lookupSessionUser(sessionToken);
}
export async function getSessionUserFromCookies(): Promise<SessionUser | null> {
  const store = await cookies();
  const sessionToken =
    store.get("authjs.session-token")?.value ??
    store.get("__Secure-authjs.session-token")?.value;
  if (!sessionToken) return null;
  return lookupSessionUser(sessionToken);
}
