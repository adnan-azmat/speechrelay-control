import { eq, and } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, memberships, organizations, projects } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
export async function memberProject(request: Request, projectId: string) {
  const user = await getSessionUser(request);
  if (!user)
    return { failure: error("unauthorized", "Authentication required", 401) };
  const rows = await getDb()
    .select({
      id: projects.id,
      organizationId: projects.organizationId,
      planCode: organizations.planCode,
    })
    .from(projects)
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, user.id),
      ),
    )
    .where(eq(projects.id, projectId));
  return rows[0]
    ? { user, project: rows[0] }
    : { failure: error("not_found", "Resource not found", 404) };
}
export async function memberKey(request: Request, keyId: string) {
  const user = await getSessionUser(request);
  if (!user)
    return { failure: error("unauthorized", "Authentication required", 401) };
  const rows = await getDb()
    .select({ keyId: apiKeys.keyId })
    .from(apiKeys)
    .innerJoin(projects, eq(apiKeys.projectId, projects.id))
    .innerJoin(
      memberships,
      and(
        eq(memberships.organizationId, projects.organizationId),
        eq(memberships.userId, user.id),
      ),
    )
    .where(eq(apiKeys.keyId, keyId));
  return rows[0]
    ? { user }
    : { failure: error("not_found", "Resource not found", 404) };
}
