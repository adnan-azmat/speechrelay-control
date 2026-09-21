import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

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

  it("ships the strict script policy as report-only while no nonce exists", async () => {
    const csp = valueOf(
      await headerRules(),
      "Content-Security-Policy-Report-Only",
    );
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(scriptDirective(csp)).not.toContain("unsafe-inline");
    expect(scriptDirective(csp)).not.toContain("unsafe-eval");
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
