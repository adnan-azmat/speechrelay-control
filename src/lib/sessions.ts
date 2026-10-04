import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  contentDeletions,
  memberships,
  playgroundGrants,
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
  type DeletionClient,
} from "@/lib/content-deletion";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import {
  API_DEFAULT_RETENTION_SECONDS,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
  type RetentionSeconds,
} from "@/lib/retention";

// One page of history. The query fetches one extra row to tell whether an
// older page exists; the extra row is never returned.
export const HISTORY_PAGE_SIZE = 100;

const sessionFields = {
  session_id: storedSessions.sessionId,
  surface: storedSessions.surface,
  project_id: storedSessions.projectId,
  mode: storedSessions.mode,
  started_at: storedSessions.startedAt,
  ended_at: storedSessions.endedAt,
  audio_seconds: storedSessions.audioSeconds,
  // What a row can offer to play or download, without reading either (#267).
  has_audio: sql<boolean>`${storedSessions.audioBlobPath} is not null`.mapWith(
    Boolean,
  ),
  has_transcript:
    sql<boolean>`${storedSessions.transcriptJsonl} is not null`.mapWith(
      Boolean,
    ),
  // The effective period, not the stored promise: a lowered setting shortens
  // existing sessions, and the sweep deletes them on this date, so history
  // must not show the longer one (#93 live pass, 2026-09-24).
  retention_seconds: effectiveRetentionSql().mapWith(Number),
  expires_at:
    sql<Date>`least(${storedSessions.expiresAt}, ${storedSessions.startedAt} + make_interval(secs => ${currentRetentionSql()}))`.mapWith(
      storedSessions.expiresAt,
    ),
};

const sessionDetailFields = {
  ...sessionFields,
  key_id: storedSessions.keyId,
  transcript_jsonl: storedSessions.transcriptJsonl,
  audio_blob_path: storedSessions.audioBlobPath,
};

const playgroundJoin = and(
  eq(storedSessions.provider, playgroundSettings.provider),
  eq(storedSessions.providerAccountId, playgroundSettings.providerAccountId),
);

/**
 * The current retention setting for a row, falling back to the surface
 * default. Shared with the retention sweep so a row hidden here is exactly a
 * row the sweep will physically remove.
 */
function currentRetentionSql() {
  return sql<number>`case
    when ${storedSessions.surface} = 'playground'
      then coalesce(${playgroundSettings.retentionSeconds}, ${PLAYGROUND_DEFAULT_RETENTION_SECONDS})
      else coalesce(${projects.contentRetentionSeconds}, ${API_DEFAULT_RETENTION_SECONDS})
  end`;
}

/**
 * A row is visible while the shorter of its stored and current windows has not
 * passed. Off (`0`) is its own clause rather than "expires at started_at": a
 * row whose started_at is ahead of the clock -- worker/control skew -- must
 * still be hidden after the user asked us to keep nothing. The clock is a
 * bound parameter, never SQL `now()`, so tests under fake timers are exact.
 */
function effectiveRetentionSql() {
  return sql<number>`least(${storedSessions.retentionSeconds}, ${currentRetentionSql()})`;
}

function visiblePredicate(now: Date): SQL {
  const effective = effectiveRetentionSql();
  return and(
    sql`${effective} <> 0`,
    sql`${storedSessions.startedAt} + make_interval(secs => ${effective}) > ${now}`,
  ) as SQL;
}

export type HistoryCursor = { startedAt: Date; sessionId: string };

export function encodeHistoryCursor(cursor: HistoryCursor): string {
  return Buffer.from(
    JSON.stringify({ s: cursor.startedAt.toISOString(), i: cursor.sessionId }),
  ).toString("base64url");
}

/** Null for anything that is not a cursor this app issued; never throws. */
export function decodeHistoryCursor(value: string): HistoryCursor | null {
  if (value.length === 0 || value.length > 256) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as { s?: unknown; i?: unknown };
    if (typeof parsed.s !== "string" || typeof parsed.i !== "string") {
      return null;
    }
    const startedAt = new Date(parsed.s);
    if (Number.isNaN(startedAt.valueOf())) return null;
    return { startedAt, sessionId: parsed.i };
  } catch {
    return null;
  }
}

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

export async function listSessions(
  userId: string,
  cursor: HistoryCursor | null = null,
  now = new Date(),
) {
  const db = getDb();
  const afterCursor = cursor
    ? sql`(${storedSessions.startedAt} < ${cursor.startedAt}
        or (${storedSessions.startedAt} = ${cursor.startedAt}
          and ${storedSessions.sessionId} > ${cursor.sessionId}))`
    : undefined;
  const rows = await db
    .select(sessionFields)
    .from(storedSessions)
    .leftJoin(playgroundSettings, playgroundJoin)
    .leftJoin(projects, eq(storedSessions.projectId, projects.id))
    .where(
      and(
        isNull(storedSessions.deletedAt),
        await ownershipPredicate(userId),
        visiblePredicate(now),
        afterCursor,
      ),
    )
    .orderBy(desc(storedSessions.startedAt), asc(storedSessions.sessionId))
    .limit(HISTORY_PAGE_SIZE + 1);
  const sessions = rows.slice(0, HISTORY_PAGE_SIZE);
  const last = sessions[sessions.length - 1];
  const nextCursor =
    rows.length > HISTORY_PAGE_SIZE && last
      ? encodeHistoryCursor({
          startedAt: last.started_at,
          sessionId: last.session_id,
        })
      : null;
  return { sessions, nextCursor };
}

export async function getSession(userId: string, sessionId: string) {
  const session = await findSession(userId, sessionId);
  if (!session) return null;
  // The key id and blob path are storage internals, never response fields.
  const { key_id: _keyId, audio_blob_path: _path, ...result } = session;
  return result;
}

export type SessionDetail = {
  session_id: string;
  surface: "playground" | "api";
  project_id: string | null;
  mode: string;
  started_at: Date;
  ended_at: Date;
  audio_seconds: number;
  retention_seconds: RetentionSeconds;
  /** The effective deadline, as the history row shows it (#312). */
  expires_at: Date | null;
  transcript_jsonl: string | null;
  has_audio: boolean;
};

/**
 * One session for its owner's detail page. The blob path itself never leaves
 * the database; the page only needs to know whether an audio object exists so
 * it can offer a player without promising one that is not there.
 */
export async function getSessionDetail(
  userId: string,
  sessionId: string,
): Promise<SessionDetail | null> {
  const session = await findSession(userId, sessionId);
  if (!session) return null;
  return {
    session_id: session.session_id,
    surface: session.surface === "api" ? "api" : "playground",
    project_id: session.project_id,
    mode: session.mode,
    started_at: session.started_at,
    ended_at: session.ended_at,
    audio_seconds: session.audio_seconds,
    retention_seconds: session.retention_seconds as RetentionSeconds,
    expires_at: session.expires_at,
    transcript_jsonl: session.transcript_jsonl,
    has_audio: session.audio_blob_path !== null,
  };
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
  client: DeletionClient | null = contentBlobClientFromEnv(),
) {
  const db = getDb();
  const visible = await findSession(userId, sessionId, true);
  if (!visible) return null;
  const owned = await ownershipPredicate(userId);
  const now = new Date();
  // Do not filter deletedAt: a second delete must not become an existence oracle.
  const row = await db.transaction(async (tx) => {
    // The same owner-row lock history discovery takes before it inserts
    // (#215), so the two decisions about this session are serialized.
    if (visible.surface === "playground") {
      await tx
        .select({ keyId: playgroundGrants.keyId })
        .from(playgroundGrants)
        .where(eq(playgroundGrants.keyId, visible.key_id))
        .for("update");
    } else if (visible.project_id) {
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, visible.project_id))
        .for("update");
    }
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

async function findSession(
  userId: string,
  sessionId: string,
  includeDeleted = false,
) {
  const db = getDb();
  const rows = await db
    .select(sessionDetailFields)
    .from(storedSessions)
    .leftJoin(playgroundSettings, playgroundJoin)
    .leftJoin(projects, eq(storedSessions.projectId, projects.id))
    .where(
      and(
        eq(storedSessions.sessionId, sessionId),
        includeDeleted ? undefined : isNull(storedSessions.deletedAt),
        await ownershipPredicate(userId),
        visiblePredicate(new Date()),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}
