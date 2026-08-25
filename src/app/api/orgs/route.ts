import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, organizations } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { error } from "@/lib/http";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Authentication required", 401);
  const rows = await getDb()
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      plan_code: organizations.planCode,
    })
    .from(organizations)
    .innerJoin(memberships, eq(memberships.organizationId, organizations.id))
    .where(eq(memberships.userId, user.id));
  return Response.json(rows);
}
