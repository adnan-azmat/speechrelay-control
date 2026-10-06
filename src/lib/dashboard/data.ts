import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/db/client";
import { contentStorageIsLive } from "@/lib/content-blob";
import { provisionUser } from "@/lib/auth/provision";
import { describeError } from "@/lib/errors";
import { apiKeys, memberships, organizations, projects } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/session";
import type { HistoryResult, SessionDetailView } from "@/lib/dashboard/types";
import { PLAYGROUND_PROJECT_SLUG } from "@/lib/playground-project";
import { getSessionDetail, listSessions } from "@/lib/sessions";
import { legacySync, syncSessionsForUser } from "@/lib/session-sync";
import type { RetentionSeconds } from "@/lib/retention";
import { transcriptTurns } from "@/lib/transcript";

export async function listOrganizations(user: SessionUser) {
  return getDb()
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      plan_code: organizations.planCode,
    })
    .from(organizations)
    .innerJoin(memberships, eq(memberships.organizationId, organizations.id))
    .where(eq(memberships.userId, user.id));
}

/**
 * The caller's organizations, with one provisioning retry when there are none.
 * Provisioning runs in Auth.js's createUser event, so a failed or interrupted
 * setup is first visible on an authenticated page (#138). A failure is logged,
 * not thrown, so the caller can render a recoverable state.
 */
export async function ensureOrganizations(user: SessionUser) {
  const organizations = await listOrganizations(user);
  if (organizations.length > 0) return organizations;
  try {
    await provisionUser(user);
  } catch (error) {
    console.error("account_provisioning_retry_failed", describeError(error));
  }
  return listOrganizations(user);
}

/** The organization's API projects; the internal Playground project is not one (#328). */
export async function listApiProjects(user: SessionUser, orgId: string) {
  return getDb()
    .select({
      id: projects.id,
      organization_id: projects.organizationId,
      name: projects.name,
      slug: projects.slug,
      created_at: projects.createdAt,
      archived_at: projects.archivedAt,
    })
    .from(projects)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, user.id),
      ),
    )
    .where(
      and(
        eq(projects.organizationId, orgId),
        ne(projects.slug, PLAYGROUND_PROJECT_SLUG),
      ),
    );
}

export async function listKeys(user: SessionUser, projectId: string) {
  const rows = await getDb()
    .select({
      project_id: apiKeys.projectId,
      key_id: apiKeys.keyId,
      label: apiKeys.label,
      created_at: apiKeys.createdAt,
      revoked_at: apiKeys.revokedAt,
      last_used_at: apiKeys.lastUsedAt,
    })
    .from(projects)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, user.id),
      ),
    )
    .leftJoin(apiKeys, eq(apiKeys.projectId, projects.id))
    .where(eq(projects.id, projectId));
  if (!rows[0]) return null;
  return rows
    .filter((row) => row.key_id !== null)
    .sort((a, b) => b.created_at!.valueOf() - a.created_at!.valueOf())
    .map((row) => ({
      key_id: row.key_id!,
      project_id: row.project_id!,
      label: row.label!,
      created_at: row.created_at!,
      revoked_at: row.revoked_at,
      last_used_at: row.last_used_at,
    }));
}

/**
 * One session shaped for its detail page, or null when it is not the caller's
 * or no longer visible. Membership is checked inside `getSessionDetail`, so a
 * foreign session and an unknown one are the same answer here.
 */
export async function loadSessionDetail(
  userId: string,
  sessionId: string,
): Promise<SessionDetailView | null> {
  const session = await getSessionDetail(userId, sessionId);
  if (!session) return null;
  const turns = transcriptTurns(session.transcript_jsonl);
  return {
    session_id: session.session_id,
    mode: session.mode,
    started_at: session.started_at.toISOString(),
    ended_at: session.ended_at.toISOString(),
    audio_seconds: session.audio_seconds,
    retention_seconds: session.retention_seconds,
    expires_at: session.expires_at?.toISOString() ?? null,
    has_audio: session.has_audio,
    source: await sessionSource(session.surface, session.project_id),
    transcript_status:
      session.transcript_jsonl === null
        ? "none"
        : turns.length === 0
          ? "empty"
          : "stored",
    turns,
  };
}

async function sessionSource(
  surface: "playground" | "api",
  projectId: string | null,
) {
  if (surface === "playground") return "The playground";
  if (!projectId) return "An API project";
  const [project] = await getDb()
    .select({ name: projects.name })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return project?.name ?? "An API project";
}

/** Load the first Sessions page without making the client wait for hydration. */
export async function initialHistory(userId: string): Promise<HistoryResult> {
  if (!contentStorageIsLive()) {
    return {
      ok: true,
      sessions: [],
      sync: "unconfigured",
      syncProgress: { status: "unconfigured", inserted: 0 },
      nextCursor: null,
    };
  }
  try {
    const sync = await syncSessionsForUser(userId);
    const page = await listSessions(userId);
    return {
      ok: true,
      sessions: page.sessions.map((session) => ({
        session_id: session.session_id,
        mode: session.mode,
        started_at: session.started_at.toISOString(),
        audio_seconds: session.audio_seconds,
        retention_seconds: session.retention_seconds as RetentionSeconds,
        ...(session.expires_at
          ? { expires_at: session.expires_at.toISOString() }
          : {}),
        has_audio: session.has_audio,
        has_transcript: session.has_transcript,
      })),
      sync: legacySync(sync),
      syncProgress: sync,
      nextCursor: page.nextCursor,
    };
  } catch {
    return { ok: false };
  }
}
