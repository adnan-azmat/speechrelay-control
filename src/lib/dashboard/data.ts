import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, memberships, organizations, projects } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/session";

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

export async function listProjects(user: SessionUser, orgId: string) {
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
    .where(eq(projects.organizationId, orgId));
}

export async function listKeys(user: SessionUser, projectId: string) {
  const memberProject = await getDb()
    .select({ id: projects.id })
    .from(projects)
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, user.id),
      ),
    )
    .where(eq(projects.id, projectId));
  if (!memberProject[0]) return null;
  return getDb()
    .select({
      key_id: apiKeys.keyId,
      project_id: apiKeys.projectId,
      label: apiKeys.label,
      created_at: apiKeys.createdAt,
      revoked_at: apiKeys.revokedAt,
      last_used_at: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.projectId, projectId))
    .orderBy(desc(apiKeys.createdAt));
}
