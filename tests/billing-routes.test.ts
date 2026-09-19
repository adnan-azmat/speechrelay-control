import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "./helpers/db";
import {
  billingEvents,
  memberships,
  organizations,
  projectEntitlements,
  projects,
  sessions,
  users,
} from "@/db/schema";
import { POST as checkout } from "@/app/api/billing/checkout/route";
import { POST as webhook } from "@/app/api/billing/webhook/route";

const stripeNames = [
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_ID",
  "STRIPE_SUCCESS_URL",
  "STRIPE_CANCEL_URL",
] as const;
const originalFetch = globalThis.fetch;

function configureBilling() {
  process.env.STRIPE_SECRET_KEY = "sk_test_never_live";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  process.env.STRIPE_PRICE_ID = "price_audio_hour";
  process.env.STRIPE_SUCCESS_URL = "https://app.example.test/success";
  process.env.STRIPE_CANCEL_URL = "https://app.example.test/cancel";
}

async function seed() {
  const { db } = await freshDb();
  await db.insert(users).values({ id: "u1", email: "one@example.test" });
  const org = (
    await db
      .insert(organizations)
      .values({ name: "One", slug: "one" })
      .returning()
  )[0];
  if (!org) throw new Error("seed org");
  await db
    .insert(memberships)
    .values({ organizationId: org.id, userId: "u1", role: "member" });
  await db.insert(sessions).values({
    sessionToken: "live",
    userId: "u1",
    expires: new Date(Date.now() + 60_000),
  });
  const project = (
    await db
      .insert(projects)
      .values({ organizationId: org.id, name: "API", slug: "api" })
      .returning()
  )[0];
  if (!project) throw new Error("seed project");
  return { db, org, project };
}

function checkoutRequest(organizationId: string, authenticated = true) {
  return new Request("http://x/api/billing/checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://x",
      ...(authenticated ? { cookie: "authjs.session-token=live" } : {}),
    },
    body: JSON.stringify({ organizationId }),
  });
}

function fourSpeakerCheckoutRequest(organizationId: string, projectId: string) {
  return new Request("http://x/api/billing/checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://x",
      cookie: "authjs.session-token=live",
    },
    body: JSON.stringify({
      organizationId,
      projectId,
      product: "four_speaker_sessions",
    }),
  });
}

function signedWebhook(event: object, secret = "whsec_test") {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  return new Request("http://x/api/billing/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${timestamp},v1=${digest}`,
    },
    body: payload,
  });
}

afterEach(() => {
  for (const name of stripeNames) delete process.env[name];
  globalThis.fetch = originalFetch;
});

describe("billing routes", () => {
  it("returns 503 for checkout while billing is unconfigured", async () => {
    const response = await checkout(checkoutRequest("not-used"));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: { code: "billing_disabled", message: "Billing is not configured" },
    });
  });

  it("keeps the four-speaker purchase dark while billing is unconfigured", async () => {
    const { db, org, project } = await seed();
    const response = await checkout(
      fourSpeakerCheckoutRequest(org.id, project.id),
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: { code: "billing_disabled", message: "Billing is not configured" },
    });
    expect(await db.select().from(projectEntitlements)).toEqual([]);
  });

  it("returns 401 for an unauthenticated checkout", async () => {
    configureBilling();
    expect((await checkout(checkoutRequest("not-used", false))).status).toBe(
      401,
    );
  });

  it("creates checkout sessions with the exact expected form fields", async () => {
    configureBilling();
    const { org } = await seed();
    let posted: URLSearchParams | undefined;
    globalThis.fetch = (async (_url, init) => {
      posted = new URLSearchParams(init?.body as URLSearchParams);
      return Response.json({
        id: "cs_test",
        url: "https://checkout.example.test/cs_test",
      });
    }) as typeof fetch;

    const response = await checkout(checkoutRequest(org.id));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      url: "https://checkout.example.test/cs_test",
    });
    expect(Object.fromEntries(posted ?? [])).toEqual({
      mode: "subscription",
      "line_items[0][price]": "price_audio_hour",
      "line_items[0][quantity]": "1",
      customer_email: "one@example.test",
      client_reference_id: org.id,
      success_url: "https://app.example.test/success",
      cancel_url: "https://app.example.test/cancel",
    });
  });

  it("creates a configured four-speaker checkout and grants its project on webhook completion", async () => {
    configureBilling();
    const { db, org, project } = await seed();
    let posted: URLSearchParams | undefined;
    globalThis.fetch = (async (_url, init) => {
      posted = new URLSearchParams(init?.body as URLSearchParams);
      return Response.json({
        id: "cs_four",
        url: "https://checkout.example.test/cs_four",
      });
    }) as typeof fetch;
    expect(
      (await checkout(fourSpeakerCheckoutRequest(org.id, project.id))).status,
    ).toBe(200);
    expect(Object.fromEntries(posted ?? [])).toEqual(
      expect.objectContaining({
        "metadata[entitlement]": "four_speaker_sessions",
        "metadata[project_id]": project.id,
      }),
    );
    const event = {
      id: "evt_four",
      type: "checkout.session.completed",
      data: {
        object: {
          client_reference_id: org.id,
          customer: "cus_4",
          subscription: "sub_4",
          status: "active",
          metadata: {
            entitlement: "four_speaker_sessions",
            project_id: project.id,
          },
        },
      },
    };
    expect((await webhook(signedWebhook(event))).status).toBe(200);
    expect(await db.select().from(projectEntitlements)).toEqual([
      expect.objectContaining({
        projectId: project.id,
        code: "four_speaker_sessions",
      }),
    ]);
  });

  it("makes a replayed four-speaker webhook a no-op", async () => {
    configureBilling();
    const { db, org, project } = await seed();
    const event = {
      id: "evt_four_replay",
      type: "checkout.session.completed",
      data: {
        object: {
          client_reference_id: org.id,
          metadata: {
            entitlement: "four_speaker_sessions",
            project_id: project.id,
          },
        },
      },
    };
    expect((await webhook(signedWebhook(event))).status).toBe(200);
    const replay = {
      ...event,
      data: {
        object: {
          ...event.data.object,
          customer: "cus_changed",
          status: "canceled",
        },
      },
    };
    expect((await webhook(signedWebhook(replay))).status).toBe(200);
    expect(await db.select().from(projectEntitlements)).toHaveLength(1);
    expect(await db.select().from(billingEvents)).toEqual([
      expect.objectContaining({ id: "evt_four_replay" }),
    ]);
    expect(
      (
        await db
          .select()
          .from(organizations)
          .where(eq(organizations.id, org.id))
      )[0],
    ).toEqual(expect.objectContaining({ subscriptionStatus: null }));
  });

  it("rejects webhooks with an invalid signature", async () => {
    configureBilling();
    const response = await webhook(
      signedWebhook(
        { id: "evt_bad", type: "checkout.session.completed" },
        "wrong",
      ),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: { code: "invalid_signature", message: "Signature is invalid" },
    });
  });

  it("rejects a bad signature without granting a four-speaker entitlement", async () => {
    configureBilling();
    const { db, org, project } = await seed();
    const response = await webhook(
      signedWebhook(
        {
          id: "evt_four_bad",
          type: "checkout.session.completed",
          data: {
            object: {
              client_reference_id: org.id,
              metadata: {
                entitlement: "four_speaker_sessions",
                project_id: project.id,
              },
            },
          },
        },
        "wrong",
      ),
    );
    expect(response.status).toBe(400);
    expect(await db.select().from(projectEntitlements)).toEqual([]);
    expect(await db.select().from(billingEvents)).toEqual([]);
  });

  it("updates an organization for checkout completion and ignores a replay", async () => {
    configureBilling();
    const { db, org } = await seed();
    const event = {
      id: "evt_checkout",
      type: "checkout.session.completed",
      data: {
        object: {
          client_reference_id: org.id,
          customer: "cus_1",
          subscription: "sub_1",
          status: "active",
        },
      },
    };
    expect((await webhook(signedWebhook(event))).status).toBe(200);
    expect(
      (
        await db
          .select()
          .from(organizations)
          .where(eq(organizations.id, org.id))
      )[0],
    ).toEqual(
      expect.objectContaining({
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        subscriptionStatus: "active",
      }),
    );

    const replay = {
      ...event,
      data: {
        object: {
          ...event.data.object,
          customer: "cus_changed",
          subscription: "sub_changed",
          status: "canceled",
        },
      },
    };
    expect((await webhook(signedWebhook(replay))).status).toBe(200);
    expect(
      (
        await db
          .select()
          .from(organizations)
          .where(eq(organizations.id, org.id))
      )[0],
    ).toEqual(
      expect.objectContaining({
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        subscriptionStatus: "active",
      }),
    );
  });

  it("returns 200 for an unknown event type", async () => {
    configureBilling();
    expect(
      (
        await webhook(
          signedWebhook({
            id: "evt_unknown",
            type: "invoice.created",
            data: {},
          }),
        )
      ).status,
    ).toBe(200);
  });
});
