import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import { proxy } from "@/proxy";
import { siteHref } from "@/design/sites";
import { strictPolicy } from "../csp-policy.mjs";

// The header rules are the whole product of #125 and #160; assert on the config
// the server actually serves rather than on a copy of the strings.
async function headerRules() {
  return (await nextConfig.headers?.()) ?? [];
}

function valueOf(
  rules: Awaited<ReturnType<typeof headerRules>>,
  key: string,
): string | undefined {
  for (const rule of rules) {
    const header = rule.headers.find(
      (h) => h.key.toLowerCase() === key.toLowerCase(),
    );
    if (header) return header.value;
  }
  return undefined;
}

function scriptDirective(csp: string | undefined): string {
  return (
    csp
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("script-src")) ?? ""
  );
}

describe("security response headers (#125)", () => {
  it("sets the response hardening headers", async () => {
    const rules = await headerRules();
    expect(valueOf(rules, "X-Content-Type-Options")).toBe("nosniff");
    expect(valueOf(rules, "Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(valueOf(rules, "X-Frame-Options")).toBe("DENY");
    expect(valueOf(rules, "Permissions-Policy")).toContain("microphone=()");
  });

  it("sets HSTS with includeSubDomains and without preload", async () => {
    const hsts = valueOf(await headerRules(), "Strict-Transport-Security");
    expect(hsts).toContain("includeSubDomains");
    expect(hsts).not.toContain("preload");
  });

  it("enforces frame-ancestors and no inline script in the enforced CSP", async () => {
    const csp = valueOf(await headerRules(), "Content-Security-Policy");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("sends no report-only policy, since the strict one is enforced (#228)", async () => {
    expect(
      valueOf(await headerRules(), "Content-Security-Policy-Report-Only"),
    ).toBeUndefined();
  });
});

// The proxy serves every page with the strict policy and a fresh nonce; Next
// reads it from the request header and puts the nonce on its scripts (#228).
describe("the strict page policy (#228)", () => {
  const page = () =>
    proxy(new NextRequest("https://app.example.test/dashboard"));

  it("gives each page request its own script nonce", () => {
    const first = page();
    const policy = first.headers.get("content-security-policy") ?? "";
    const script = scriptDirective(policy);

    expect(script).toMatch(/^script-src 'self' 'nonce-[A-Za-z0-9+/]{22}=='$/);
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    // Next renders from the request's copy of the policy.
    expect(
      first.headers.get("x-middleware-request-content-security-policy"),
    ).toBe(policy);
    expect(
      scriptDirective(page().headers.get("content-security-policy") ?? ""),
    ).not.toBe(script);
  });

  it("lets the session player load audio from the content account only (#267)", () => {
    const media = (account: string | undefined) =>
      strictPolicy("n", account)
        .split("; ")
        .find((part) => part.startsWith("media-src"));
    expect(media("speechrelayartifacts")).toBe(
      "media-src 'self' https://speechrelayartifacts.blob.core.windows.net",
    );
    // Unset, or anything that is not an account name, adds no origin.
    expect(media(undefined)).toBe("media-src 'self'");
    expect(media("x.evil.test; script-src *")).toBe("media-src 'self'");
  });

  it("keeps the form-action targets of the header", async () => {
    const header = valueOf(await headerRules(), "Content-Security-Policy");
    const formAction = (csp: string | undefined) =>
      csp?.split("; ").find((part) => part.startsWith("form-action"));
    expect(
      formAction(page().headers.get("content-security-policy") ?? ""),
    ).toBe(formAction(header));
  });
});

describe("no-JS sign-in and sign-out redirects", () => {
  // A no-JS server-action form is a native POST that redirects off-origin, and
  // browsers block that redirect unless form-action lists its target. The live
  // no-JS sign-in POST answered 303 to github.com (2026-09-23).
  it("lets the form POST redirect to every provider and site it can reach", async () => {
    const formAction = valueOf(await headerRules(), "Content-Security-Policy")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("form-action"))
      ?.split(" ")
      .slice(1);
    // Exact, so an accidental widening fails as well as a missing target.
    expect(formAction).toEqual([
      "'self'",
      "https://github.com",
      "https://accounts.google.com",
      new URL(siteHref("www")).origin,
      new URL(siteHref("play")).origin,
    ]);
  });
});

describe("never cache a dashboard response (#160)", () => {
  it("marks every non-asset response private and no-store", async () => {
    const rules = await headerRules();
    expect(valueOf(rules, "Cache-Control")).toBe("private, no-store");
  });

  it("preserves hashed asset caching", async () => {
    const rules = await headerRules();
    expect(
      rules.every((rule) => rule.source.includes("(?!_next/static)")),
    ).toBe(true);
  });
});
