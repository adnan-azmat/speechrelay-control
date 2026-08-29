import { eq, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { billingEvents, organizations } from "@/db/schema";
import { getBillingConfig } from "@/lib/billing/config";
import { verifyStripeSignature } from "@/lib/billing/signature";
import { error } from "@/lib/http";

export const runtime = "nodejs";

type StripeObject = {
  id?: unknown;
  customer?: unknown;
  subscription?: unknown;
  client_reference_id?: unknown;
  status?: unknown;
};

type StripeEvent = {
  id?: unknown;
  type?: unknown;
  data?: { object?: unknown };
};

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function POST(request: Request) {
  const config = getBillingConfig();
  if (!config)
    return error("billing_disabled", "Billing is not configured", 503);

  // Signature verification must use the exact body Stripe sent; parsing and
  // re-serializing JSON would change the signed payload.
  const payload = await request.text();
  const header = request.headers.get("stripe-signature");
  if (
    !header ||
    !verifyStripeSignature({
      payload,
      header,
      secret: config.webhookSecret,
      nowSeconds: Math.floor(Date.now() / 1000),
    })
  ) {
    return error("invalid_signature", "Signature is invalid", 400);
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(payload) as StripeEvent;
  } catch {
    return error("bad_request", "Invalid webhook payload", 400);
  }
  const eventId = stringValue(event.id);
  const type = stringValue(event.type);
  if (!eventId || !type)
    return error("bad_request", "Invalid webhook payload", 400);
  if (
    type !== "checkout.session.completed" &&
    type !== "customer.subscription.updated" &&
    type !== "customer.subscription.deleted"
  ) {
    return new Response(null, { status: 200 });
  }

  const object = event.data?.object as StripeObject | undefined;
  if (!object || typeof object !== "object") {
    return error("bad_request", "Invalid webhook payload", 400);
  }
  const customerId = stringValue(object.customer);
  const subscriptionId =
    type === "checkout.session.completed"
      ? stringValue(object.subscription)
      : stringValue(object.id);
  const status = stringValue(object.status);

  await getDb().transaction(async (tx) => {
    const inserted = await tx
      .insert(billingEvents)
      .values({ id: eventId, type })
      .onConflictDoNothing()
      .returning({ id: billingEvents.id });
    if (!inserted[0]) return;

    if (type === "checkout.session.completed") {
      const organizationId = stringValue(object.client_reference_id);
      if (!organizationId) return;
      await tx
        .update(organizations)
        .set({
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
          subscriptionStatus: status,
          updatedAt: new Date(),
        })
        .where(eq(organizations.id, organizationId));
      return;
    }

    if (!subscriptionId && !customerId) return;
    await tx
      .update(organizations)
      .set({
        stripeCustomerId: customerId,
        stripeSubscriptionId: subscriptionId,
        subscriptionStatus: status,
        updatedAt: new Date(),
      })
      .where(
        or(
          subscriptionId
            ? eq(organizations.stripeSubscriptionId, subscriptionId)
            : undefined,
          customerId
            ? eq(organizations.stripeCustomerId, customerId)
            : undefined,
        ),
      );
  });
  return new Response(null, { status: 200 });
}
