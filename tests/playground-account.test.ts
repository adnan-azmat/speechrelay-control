import { afterEach, describe, expect, it } from "vitest";
import { GET as accountGET } from "@/app/api/playground/account/route";
import { GET as returnGET } from "@/app/playground/route";
import {
  accounts,
  apiKeys,
  playgroundAttempts,
  playgroundGrants,
  playgroundLedger,
  sessions,
  users,
} from "@/db/schema";
import { allowedRedirect } from "@/lib/playground";
import { siteHref } from "@/design/sites";
import { freshDb } from "./helpers/db";

const PLAY = "https://play.speechrelay.online";

afterEach(() => {
  delete process.env.PLAYGROUND_ORIGIN;
});

async function seedSignedIn() {
  const { db } = await freshDb();
  await db
    .insert(users)
    .values({ id: "u1", name: "Ada", email: "ada@example.test" });
  await db.insert(accounts).values({
    userId: "u1",
    type: "oauth",
    provider: "github",
    providerAccountId: "github-u1",
  });
  await db.insert(sessions).values({
    sessionToken: "live",
    userId: "u1",
    expires: new Date(Date.now() + 60_000),
  });
  return db;
}

function get(url: string, headers: Record<string, string> = {}) {
  return new Request(url, { headers });
}

async function account(request: Request) {
  return (await accountGET(request))!;
}

describe("playground account check", () => {
  it("names a signed-in visitor's provider without the email, and writes nothing", async () => {
    const db = await seedSignedIn();
    process.env.PLAYGROUND_ORIGIN = PLAY;
    const counts = async () => [
      (await db.select().from(apiKeys)).length,
      (await db.select().from(playgroundGrants)).length,
      (await db.select().from(playgroundAttempts)).length,
      // The ledger too: the allowance figure this route now reports (#197) is
      // read with ledgerTotals precisely so it does not take reconcileLedger's
      // row lock or write its row. Swapping one for the other would serialise
      // every playground page load behind issuance, and this is what notices.
      (await db.select().from(playgroundLedger)).length,
    ];
    const before = await counts();
    for (let i = 0; i < 3; i += 1) {
      const response = await account(
        get("https://app.example/api/playground/account", {
          origin: PLAY,
          cookie: "__Secure-authjs.session-token=live",
        }),
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        signed_in: true,
        name: "Ada",
        provider: "github",
        // null, not 0: with no key store configured here the allowance cannot
        // be read, and "no figure to show" must never read as "none left".
        remaining_seconds: null,
      });
      expect(text).not.toContain("ada@example.test");
      expect(response.headers.get("access-control-allow-origin")).toBe(PLAY);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(await counts()).toEqual(before);
  });

  it("reports a missing or expired session as signed out", async () => {
    const db = await seedSignedIn();
    process.env.PLAYGROUND_ORIGIN = PLAY;
    const anonymous = await account(
      get("https://app.example/api/playground/account", { origin: PLAY }),
    );
    expect(await anonymous.json()).toEqual({ signed_in: false });
    await db.update(sessions).set({ expires: new Date(Date.now() - 1_000) });
    const expired = await account(
      get("https://app.example/api/playground/account", {
        origin: PLAY,
        cookie: "authjs.session-token=live",
      }),
    );
    expect(await expired.json()).toEqual({ signed_in: false });
  });

  it("is inert when disabled and refuses other origins without CORS", async () => {
    await seedSignedIn();
    const request = (origin: string) =>
      get("https://app.example/api/playground/account", {
        origin,
        cookie: "authjs.session-token=live",
      });
    expect((await account(request(PLAY))).status).toBe(404);
    process.env.PLAYGROUND_ORIGIN = PLAY;
    const refused = await account(request("https://attacker.example"));
    expect(refused.status).toBe(403);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
    expect(await refused.text()).not.toContain("Ada");
  });
});

describe("return to the playground after sign-in", () => {
  it("sends a signed-in visitor straight to the playground, ignoring any target parameter", async () => {
    await seedSignedIn();
    process.env.PLAYGROUND_ORIGIN = PLAY;
    const response = await returnGET(
      get(
        "https://app.example/playground?callbackUrl=https://attacker.example&next=https://attacker.example",
        { cookie: "authjs.session-token=live" },
      ),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${PLAY}/`);
  });

  it("sends a signed-out visitor to sign-in with a same-origin callback back here", async () => {
    await freshDb();
    process.env.PLAYGROUND_ORIGIN = PLAY;
    const response = await returnGET(
      get(
        "https://app.example/playground?callbackUrl=https://attacker.example",
      ),
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("https://app.example");
    expect(location.pathname).toBe("/api/auth/signin");
    expect(location.searchParams.get("callbackUrl")).toBe("/playground");
  });

  it("does not exist without a configured playground", async () => {
    await freshDb();
    expect(
      (await returnGET(get("https://app.example/playground"))).status,
    ).toBe(404);
  });

  it("allows only this app, the exact playground and the marketing site", () => {
    const app = "https://app.speechrelay.online";
    const marketing = siteHref("www");
    expect(allowedRedirect("/dashboard", app, PLAY)).toBe(`${app}/dashboard`);
    expect(allowedRedirect(`${app}/dashboard`, app, PLAY)).toBe(
      `${app}/dashboard`,
    );
    expect(allowedRedirect(PLAY, app, PLAY)).toBe(PLAY);
    // Signing out lands on the marketing site (owner, 2026-09-18), so it is on
    // the allowlist — as one exact origin, never as a subdomain wildcard.
    expect(allowedRedirect(marketing, app, PLAY)).toBe(marketing);
    for (const crafted of [
      "https://attacker.example",
      `${PLAY}.attacker.example`,
      "https://play.speechrelay.online@attacker.example",
      "http://play.speechrelay.online",
      "javascript:alert(1)",
      "not a url",
      // The marketing origin's own near misses: a wildcard over
      // speechrelay.online would have let all four of these through.
      `${marketing}.attacker.example`,
      `${marketing}@attacker.example`,
      marketing.replace("https://", "http://"),
      "https://unknown.speechrelay.online",
    ])
      expect(allowedRedirect(crafted, app, PLAY), crafted).toBe(app);
    expect(allowedRedirect(PLAY, app, undefined)).toBe(app);
    expect(allowedRedirect(PLAY, app, "")).toBe(app);
    // The marketing origin does not depend on the playground being configured.
    expect(allowedRedirect(marketing, app, undefined)).toBe(marketing);
  });
});
