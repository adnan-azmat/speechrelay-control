import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  contentDeletions,
  memberships,
  playgroundSettings,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  AUDIO_URL_TTL_MS,
  CONTENT_TIERS,
  contentBlobClientFromEnv,
  contentPrefix,
  quoteSegment,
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
  key_id: storedSessions.keyId,
  transcript_jsonl: storedSessions.transcriptJsonl,
  audio_blob_path: storedSessions.audioBlobPath,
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
  if (!session) return null;
  // The key id and blob path are storage internals, never response fields.
  const { key_id: _keyId, audio_blob_path: _path, ...result } = session;
  return withoutRetentionFields(result);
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

export type AudioUrlResult =
  | { status: "ok"; url: string }
  | { status: "not_found" }
  | { status: "unavailable" };

/**
 * Signs a short-lived read URL for a visible session's audio. The blob path is
 * rebuilt from the row's owner and session id rather than trusted, and any
 * recorded deletion refuses signing even if a tombstone was somehow missed.
 */
export async function getSessionAudioUrl(
  userId: string,
  sessionId: string,
  client: ContentBlobClient | null = contentBlobClientFromEnv(),
  now = new Date(),
): Promise<AudioUrlResult> {
  const session = await findSession(userId, sessionId);
  const owner =
    session?.surface === "playground" ? session.key_id : session?.project_id;
  const path = session?.audio_blob_path;
  if (!session || !owner || !path) return { status: "not_found" };
  const suffix = `/${quoteSegment(owner)}/${quoteSegment(sessionId)}/audio.wav`;
  if (
    !CONTENT_TIERS.some(
      (tier) => path === `${contentPrefix()}/${tier}${suffix}`,
    )
  ) {
    return { status: "not_found" };
  }
  const [deletion] = await getDb()
    .select({ owner: contentDeletions.owner })
    .from(contentDeletions)
    .where(
      and(
        eq(contentDeletions.owner, owner),
        inArray(contentDeletions.sessionId, [sessionId, ""]),
      ),
    )
    .limit(1);
  if (deletion) return { status: "not_found" };
  if (!client) return { status: "unavailable" };
  const downloadName = `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.wav`;
  try {
    const url = await client.signReadUrl(
      path,
      new Date(now.valueOf() + AUDIO_URL_TTL_MS),
      downloadName,
    );
    return { status: "ok", url };
  } catch (cause) {
    // The error type only: a signed URL or blob name must never reach logs.
    console.error(
      `audio_sign.failed error=${cause instanceof Error ? cause.name : "unknown"}`,
    );
    return { status: "unavailable" };
  }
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
