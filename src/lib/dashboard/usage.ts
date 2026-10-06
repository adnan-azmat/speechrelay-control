import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, memberships, projects } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/session";
import { getKeyStore } from "@/lib/keystore";
import { PLAYGROUND_PROJECT_SLUG } from "@/lib/playground-project";

export type UsageKey = {
  key_id: string;
  label: string;
  project_id: string | null;
  revoked_at: string | null;
  quota_audio_seconds: number | null;
  consumed_audio_seconds: number;
  expires_at: string | null;
  scopes: string;
};

export type UsageProject = {
  id: string | null;
  name: string;
  /** The internal Playground project, whose keys are playground grants. */
  playground?: boolean;
};

/**
 * Returns only usage fields that can safely be rendered. Keystore records also
 * contain authentication material, so it must not escape this boundary.
 */
export async function listUsageKeys(
  user: SessionUser,
  organizationId: string,
): Promise<{ projects: UsageProject[]; keys: UsageKey[] }> {
  const rows = await getDb()
    .select({ id: projects.id, name: projects.name, slug: projects.slug })
    .from(projects)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, user.id),
      ),
    )
    .where(eq(projects.organizationId, organizationId));
  // Playground grants are attributed to the internal Playground project, so
  // its group is the playground's usage and every other group is an API
  // project's (#328).
  const memberProjects = rows.map(({ id, name, slug }) =>
    slug === PLAYGROUND_PROJECT_SLUG
      ? { id, name: "Playground", playground: true }
      : { id, name: `API project: ${name}` },
  );
  const projectIds = new Set(memberProjects.map((project) => project.id));
  const attributedKeyIds = new Set(
    memberProjects.length === 0
      ? []
      : (
          await getDb()
            .select({ key_id: apiKeys.keyId })
            .from(apiKeys)
            .where(inArray(apiKeys.projectId, [...projectIds]))
        ).map((key) => key.key_id),
  );
  const records = await (await getKeyStore()).list();
  const keys = records
    .filter(
      (record) =>
        projectIds.has(record.project_id ?? "") ||
        (record.project_id === null && attributedKeyIds.has(record.key_id)),
    )
    .map((record) => ({
      key_id: record.key_id,
      label: record.label,
      project_id: record.project_id,
      revoked_at: record.revoked_at,
      quota_audio_seconds: record.quota_audio_seconds,
      consumed_audio_seconds: record.consumed_audio_seconds,
      expires_at: record.expires_at,
      scopes: record.scopes,
    }));

  return {
    projects: [...memberProjects, { id: null, name: "Unattributed" }],
    keys,
  };
}
