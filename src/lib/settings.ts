import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { RetentionSettings } from "@/lib/dashboard/types";
import { memberships, playgroundSettings, projects } from "@/db/schema";
import { resolvePlaygroundAccount } from "@/lib/playground-ledger";
import {
  isRetentionChoice,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
  type RetentionSeconds,
} from "@/lib/retention";

export async function getPlaygroundRetention(
  userId: string,
): Promise<RetentionSeconds> {
  const db = getDb();
  const account = await resolvePlaygroundAccount(db, userId);
  if (!account) return PLAYGROUND_DEFAULT_RETENTION_SECONDS;
  const rows = await db
    .select({ retention_seconds: playgroundSettings.retentionSeconds })
    .from(playgroundSettings)
    .where(
      and(
        eq(playgroundSettings.provider, account.provider),
        eq(playgroundSettings.providerAccountId, account.providerAccountId),
      ),
    )
    .limit(1);
  return (
    (rows[0]?.retention_seconds as RetentionSeconds | undefined) ??
    PLAYGROUND_DEFAULT_RETENTION_SECONDS
  );
}

export async function setPlaygroundRetention(
  userId: string,
  seconds: unknown,
): Promise<RetentionSeconds | null> {
  assertRetentionChoice(seconds);
  const db = getDb();
  const account = await resolvePlaygroundAccount(db, userId);
  if (!account) return null;
  await db
    .insert(playgroundSettings)
    .values({
      provider: account.provider,
      providerAccountId: account.providerAccountId,
      retentionSeconds: seconds,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        playgroundSettings.provider,
        playgroundSettings.providerAccountId,
      ],
      set: { retentionSeconds: seconds, updatedAt: new Date() },
    });
  return seconds;
}

export async function getProjectRetention(
  userId: string,
  projectId: string,
): Promise<RetentionSeconds | null> {
  const project = await memberProject(userId, projectId);
  return project ? (project.retention_seconds as RetentionSeconds) : null;
}

export async function setProjectRetention(
  userId: string,
  projectId: string,
  seconds: unknown,
): Promise<RetentionSeconds | null> {
  assertRetentionChoice(seconds);
  const project = await memberProject(userId, projectId);
  if (!project) return null;
  await getDb()
    .update(projects)
    .set({ contentRetentionSeconds: seconds })
    .where(eq(projects.id, projectId));
  return seconds;
}

export async function listProjectRetentions(userId: string) {
  return getDb()
    .select({
      project_id: projects.id,
      retention_seconds: projects.contentRetentionSeconds,
    })
    .from(projects)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, userId),
      ),
    );
}

export async function getRetentionSettings(
  userId: string,
): Promise<RetentionSettings> {
  const [playground_retention_seconds, projects] = await Promise.all([
    getPlaygroundRetention(userId),
    listProjectRetentions(userId),
  ]);
  return {
    playground_retention_seconds,
    projects: projects.map((project) => ({
      project_id: project.project_id,
      retention_seconds: project.retention_seconds as RetentionSeconds,
    })),
  };
}

async function memberProject(userId: string, projectId: string) {
  const rows = await getDb()
    .select({
      id: projects.id,
      retention_seconds: projects.contentRetentionSeconds,
    })
    .from(projects)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, userId),
      ),
    )
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0] ?? null;
}

function assertRetentionChoice(
  value: unknown,
): asserts value is RetentionSeconds {
  if (!isRetentionChoice(value)) {
    throw new RangeError("retention_seconds must be a retention choice");
  }
}
