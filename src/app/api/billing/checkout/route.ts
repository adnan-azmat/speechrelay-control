import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { memberships, projects } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { getBillingConfig } from "@/lib/billing/config";
import { createCheckoutSession } from "@/lib/billing/stripe";
import { error } from "@/lib/http";
import { FOUR_SPEAKER_ENTITLEMENT } from "@/lib/billing/entitlements";
import { requestOriginFailure } from "@/lib/request-origin";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const config = getBillingConfig();
  if (!config)
    return error("billing_disabled", "Billing is not configured", 503);

  const user = await getSessionUser(request);
  if (!user) return error("unauthorized", "Authentication required", 401);

  let organizationId: string | undefined;
  let projectId: string | undefined;
  let product: string | undefined;
  try {
    const body: unknown = await request.json();
    if (body && typeof body === "object") {
      organizationId = (body as { organizationId?: unknown }).organizationId as
        | string
        | undefined;
      projectId = (body as { projectId?: unknown }).projectId as
        | string
        | undefined;
      product = (body as { product?: unknown }).product as string | undefined;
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

  let metadata: Record<string, string> | undefined;
  if (product !== undefined || projectId !== undefined) {
    if (product !== FOUR_SPEAKER_ENTITLEMENT || !projectId) {
      return error(
        "bad_request",
        "A valid project four-speaker product is required",
        400,
      );
    }
    const project = (
      await getDb()
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.id, projectId),
            eq(projects.organizationId, membership.organizationId),
          ),
        )
    )[0];
    if (!project) return error("not_found", "Resource not found", 404);
    metadata = {
      entitlement: FOUR_SPEAKER_ENTITLEMENT,
      project_id: project.id,
    };
  }

  const session = await createCheckoutSession({
    config,
    customerEmail: user.email,
    clientReferenceId: membership.organizationId,
    metadata,
  });
  return Response.json({ url: session.url });
}
