import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { getBillingConfig } from "@/lib/billing/config";
import { createCheckoutSession } from "@/lib/billing/stripe";
import { error } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const config = getBillingConfig();
  if (!config)
    return error("billing_disabled", "Billing is not configured", 503);

  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Authentication required", 401);

  let organizationId: string | undefined;
  try {
    const body: unknown = await request.json();
    if (body && typeof body === "object") {
      organizationId = (body as { organizationId?: unknown }).organizationId as
        | string
        | undefined;
    }
  } catch {
    return error("bad_request", "organizationId is required", 400);
  }
  if (!organizationId || typeof organizationId !== "string") {
    return error("bad_request", "organizationId is required", 400);
  }

  const membership = (
    await getDb()
      .select({ organizationId: memberships.organizationId })
      .from(memberships)
      .where(
        and(
          eq(memberships.organizationId, organizationId),
          eq(memberships.userId, user.id),
        ),
      )
  )[0];
  if (!membership) return error("not_found", "Resource not found", 404);

  const session = await createCheckoutSession({
    config,
    customerEmail: user.email,
    clientReferenceId: membership.organizationId,
  });
  return Response.json({ url: session.url });
}
