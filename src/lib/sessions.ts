import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  memberships,
  playgroundSettings,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  contentBlobClientFromEnv,
  type ContentBlobClient,
} from "@/lib/content-blob";
import {
  recordSessionDeletion,
  retryContentDeletions,
} from "@/lib/content-deletion";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import {
  API_DEFAULT_RETENTION_SECONDS,
  effectiveExpiresAt,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
  RETENTION_OFF,
  type RetentionSeconds,
} from "@/lib/retention";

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
  transcript_jsonl: storedSessions.transcriptJsonl,
};

const retentionFields = {
  playground_retention_seconds: playgroundSettings.retentionSeconds,
  project_retention_seconds: projects.contentRetentionSeconds,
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
  const rows = await db
    .select({ ...sessionFields, ...retentionFields })
    .from(storedSessions)
    .leftJoin(
      playgroundSettings,
      and(
        eq(storedSessions.provider, playgroundSettings.provider),
        eq(
          storedSessions.providerAccountId,
          playgroundSettings.providerAccountId,
        ),
      ),
    )
    .leftJoin(projects, eq(storedSessions.projectId, projects.id))
    .where(
      and(isNull(storedSessions.deletedAt), await ownershipPredicate(userId)),
    )
    .orderBy(desc(storedSessions.startedAt), asc(storedSessions.sessionId));
  return rows
    .filter(isSessionVisible)
    .map(withoutRetentionFields)
    .slice(0, 100);
}

export async function getSession(userId: string, sessionId: string) {
  const session = await findSession(userId, sessionId);
  return session ? withoutRetentionFields(session) : null;
}

export async function getSessionTranscript(userId: string, sessionId: string) {
  const session = await findSession(userId, sessionId);
  return session
    ? {
        session_id: session.session_id,
        transcript_jsonl: session.transcript_jsonl,
      }
    : null;
}

export async function deleteSession(
  userId: string,
  sessionId: string,
  client: ContentBlobClient | null = contentBlobClientFromEnv(),
) {
  const db = getDb();
  const visible = await findSession(userId, sessionId, true);
  if (!visible) return null;
  const owned = await ownershipPredicate(userId);
  const now = new Date();
  // Do not filter deletedAt: a second delete must not become an existence oracle.
  const row = await db.transaction(async (tx) => {
    const [deleted] = await tx
      .update(storedSessions)
      .set({
        deletedAt: sql`coalesce(${storedSessions.deletedAt}, ${now})`,
        transcriptJsonl: null,
        audioBlobPath: null,
      })
      .where(and(eq(storedSessions.sessionId, sessionId), owned))
      .returning({
        sessionId: storedSessions.sessionId,
        surface: storedSessions.surface,
        keyId: storedSessions.keyId,
        projectId: storedSessions.projectId,
      });
    if (deleted) await recordSessionDeletion(tx, deleted, now);
    return deleted;
  });
  if (!row) return null;
  await retryContentDeletions(userId, client, now);
  return { session_id: row.sessionId };
}

type SessionWithRetention = {
  started_at: Date;
  expires_at: Date;
  surface: string;
  playground_retention_seconds: number | null;
  project_retention_seconds: number | null;
};

function isSessionVisible(session: SessionWithRetention): boolean {
  const currentRetentionSeconds =
    session.surface === "playground"
      ? (session.playground_retention_seconds ??
        PLAYGROUND_DEFAULT_RETENTION_SECONDS)
      : (session.project_retention_seconds ?? API_DEFAULT_RETENTION_SECONDS);
  // Off is not "expires at started_at": a row whose started_at sits in the
  // future -- clock skew between a worker and this app is enough -- would
  // otherwise still be visible after the user asked us to keep nothing.
  if (currentRetentionSeconds === RETENTION_OFF) return false;
  return (
    effectiveExpiresAt(
      session.started_at,
      session.expires_at,
      currentRetentionSeconds as RetentionSeconds,
    ) > new Date()
  );
}

function withoutRetentionFields<T extends Record<string, unknown>>(session: T) {
  const {
    playground_retention_seconds: _playgroundRetentionSeconds,
    project_retention_seconds: _projectRetentionSeconds,
    ...result
  } = session;
  return result;
}

async function findSession(
  userId: string,
  sessionId: string,
  includeDeleted = false,
) {
  const db = getDb();
  const rows = await db
    .select({ ...sessionDetailFields, ...retentionFields })
    .from(storedSessions)
    .leftJoin(
      playgroundSettings,
      and(
        eq(storedSessions.provider, playgroundSettings.provider),
        eq(
          storedSessions.providerAccountId,
          playgroundSettings.providerAccountId,
        ),
      ),
    )
    .leftJoin(projects, eq(storedSessions.projectId, projects.id))
    .where(
      and(
        eq(storedSessions.sessionId, sessionId),
        includeDeleted ? undefined : isNull(storedSessions.deletedAt),
        await ownershipPredicate(userId),
      ),
    )
    .limit(1);
  const session = rows[0];
  return session && isSessionVisible(session) ? session : null;
}
