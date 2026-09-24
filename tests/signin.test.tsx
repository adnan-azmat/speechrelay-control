import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  SignInView,
  signInCallback,
  signInMessage,
} from "@/app/signin/sign-in-view";
import {
  accountLabel,
  configuredProviders,
  type ProviderId,
} from "@/lib/auth/providers";
import { freshDb } from "./helpers/db";

const action = async () => {};

function render(providers: ProviderId[], error?: string) {
  return renderToStaticMarkup(
    <SignInView
      providers={providers}
      callbackUrl="https://play.speechrelay.online"
      message={signInMessage(error)}
      action={action}
    />,
  );
}

describe("sign-in page (#163)", () => {
  it("offers only providers with both OAuth values set", () => {
    expect(configuredProviders({})).toEqual([]);
    expect(
      configuredProviders({ AUTH_GITHUB_ID: "id", AUTH_GOOGLE_SECRET: "s" }),
    ).toEqual([]);
    expect(
      configuredProviders({
        AUTH_GITHUB_ID: "id",
        AUTH_GITHUB_SECRET: "s",
        AUTH_GOOGLE_ID: "id",
        AUTH_GOOGLE_SECRET: "s",
      }),
    ).toEqual(["github", "google"]);
  });

  it("renders local provider marks, keeps the callback, and requests nothing from another origin", () => {
    const html = render(["github", "google"]);
    expect(html).toContain("Continue with GitHub");
    expect(html).toContain("Continue with Google");
    expect(html.match(/<svg /g)).toHaveLength(2);
    expect(html).toContain(
      'name="callbackUrl" value="https://play.speechrelay.online"',
    );
    // React adds one inline form-replay script; nothing may load a resource.
    expect(html).not.toMatch(/<img|<script src|<link|authjs\.dev/);
    const origins = new Set(
      [...html.matchAll(/https?:\/\/[^/"]+/g)].map(([origin]) => origin),
    );
    expect(origins).toEqual(
      new Set([
        "https://play.speechrelay.online",
        "https://speechrelay.online",
      ]),
    );
    expect(html).toContain('href="https://speechrelay.online/privacy"');
    expect(html).toContain('href="https://speechrelay.online/terms"');
  });

  it("says which provider is missing, and that sign-in is unavailable with none", () => {
    const one = render(["github"]);
    expect(one).toContain("Continue with GitHub");
    expect(one).not.toContain("Continue with Google");
    expect(one).toContain("Sign-in with Google is not available right now.");

    const none = render([]);
    expect(none).not.toContain("<form");
    expect(none).toContain("Sign-in is unavailable right now");
  });

  it("explains a cancelled sign-in and never echoes an unknown error value", () => {
    expect(render(["github"], "OAuthCallbackError")).toContain(
      "Sign-in was cancelled or not allowed",
    );
    const forged = render(["github"], "Your account is locked, call us");
    expect(forged).toContain('role="alert"');
    expect(forged).toContain("Sign-in did not complete");
    expect(forged).not.toContain("call us");
    expect(render(["github"])).not.toContain('role="alert"');
  });

  it("says nothing when there is nothing to say", () => {
    // Signing out lands on the marketing site now (owner, 2026-09-18), so this
    // page no longer carries a signed-out notice; only real errors speak.
    expect(signInMessage(undefined)).toBeNull();
    expect(signInMessage("")).toBeNull();
    expect(signInMessage("AccessDenied")?.tone).toBe("error");
    expect(signInMessage(undefined, "1")).toEqual({
      tone: "notice",
      text: "Your account was deleted.",
    });
    expect(signInMessage(undefined, "0")).toBeNull();
  });

  it("describes the account in the playground's words, never with an email", () => {
    expect(accountLabel("Ada", "github")).toBe("Signed in with GitHub as Ada.");
    expect(accountLabel(null, "google")).toBe("Signed in with Google.");
    expect(accountLabel("Ada", "unknown")).toBe("Signed in as Ada.");
  });

  // #49: nobody agreed to anything at sign-up before this line existed.
  it("states that continuing is agreement, with working legal links", () => {
    const html = render(["github"]);
    expect(html).toMatch(/By continuing you agree to the/);
    expect(html).toContain('href="https://speechrelay.online/terms"');
    expect(html).toContain('href="https://speechrelay.online/privacy"');
  });

  it("defaults a missing callback to the dashboard", () => {
    expect(signInCallback(undefined)).toBe("/dashboard");
    expect(signInCallback(["/a", "/b"])).toBe("/dashboard");
    expect(signInCallback("/playground")).toBe("/playground");
  });

  it("points Auth.js at this page instead of its stock pages", async () => {
    await freshDb();
    const { authConfig } = await import("@/lib/auth/auth");
    expect(authConfig.pages).toEqual({
      signIn: "/signin",
      error: "/signin",
      signOut: "/signout",
    });
  }, 30_000);
});
