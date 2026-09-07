import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, projects, storedSessions } from "@/db/schema";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";

const sessionFields = {
  session_id: storedSessions.sessionId,
  surface: storedSessions.surface,
  project_id: storedSessions.projectId,
  mode: storedSessions.mode,
  started_at: storedSessions.startedAt,
  ended_at: storedSessions.endedAt,
  audio_seconds: storedSessions.audioSeconds,
  retention_seconds: storedSessions.retentionSeconds,
  expires_at: storedSessions.expiresAt,
};

const sessionDetailFields = {
  ...sessionFields,
  transcript_text: storedSessions.transcriptText,
};

async function ownershipPredicate(userId: string): Promise<SQL> {
  const db = getDb();
  const [account, memberProjects] = await Promise.all([
    resolvePlaygroundAccount(db, userId),
    db
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(
        memberships,
        and(
          eq(memberships.organizationId, projects.organizationId),
          eq(memberships.userId, userId),
        ),
      ),
  ]);
  const projectIds = memberProjects.map((project) => project.id);
  const playground = account
    ? and(
        eq(storedSessions.surface, "playground"),
        eq(storedSessions.provider, account.provider),
        eq(storedSessions.providerAccountId, account.providerAccountId),
      )
    : sql`false`;
  const api =
    projectIds.length > 0
      ? and(
          eq(storedSessions.surface, "api"),
          inArray(storedSessions.projectId, projectIds),
        )
      : sql`false`;
  return or(playground, api) as SQL;
}

export async function listSessions(userId: string) {
  const db = getDb();
  return db
    .select(sessionFields)
    .from(storedSessions)
    .where(
      and(isNull(storedSessions.deletedAt), await ownershipPredicate(userId)),
    )
    .orderBy(desc(storedSessions.startedAt), asc(storedSessions.sessionId))
    .limit(100);
}

export async function getSession(userId: string, sessionId: string) {
  const db = getDb();
  const rows = await db
    .select(sessionDetailFields)
    .from(storedSessions)
    .where(
      and(
        eq(storedSessions.sessionId, sessionId),
        isNull(storedSessions.deletedAt),
        await ownershipPredicate(userId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function getSessionTranscript(userId: string, sessionId: string) {
  const db = getDb();
  const rows = await db
    .select({
      session_id: storedSessions.sessionId,
      transcript_text: storedSessions.transcriptText,
    })
    .from(storedSessions)
    .where(
      and(
        eq(storedSessions.sessionId, sessionId),
        isNull(storedSessions.deletedAt),
        await ownershipPredicate(userId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function deleteSession(userId: string, sessionId: string) {
  const db = getDb();
  // Do not filter deletedAt: a second delete must not become an existence oracle.
  // Clearing audioBlobPath records deletion intent; this app cannot reach blob storage.
  const rows = await db
    .update(storedSessions)
    .set({ deletedAt: new Date(), transcriptText: null, audioBlobPath: null })
    .where(
      and(
        eq(storedSessions.sessionId, sessionId),
        await ownershipPredicate(userId),
      ),
    )
    .returning({ session_id: storedSessions.sessionId });
  return rows[0] ?? null;
}
