import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, projects } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Authentication required", 401);
  const org = new URL(request.url).searchParams.get("org");
  if (!org) return error("bad_request", "org is required", 400);
  const rows = await getDb()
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
    .where(eq(projects.organizationId, org));
  return Response.json(rows);
}
