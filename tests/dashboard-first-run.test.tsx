import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { memberships, organizations, projects, users } from "@/db/schema";
import { freshDb } from "./helpers/db";

const auth = vi.hoisted(() => ({
  user: null as { id: string; email: string; name: string | null } | null,
}));
const provision = vi.hoisted(() => ({ fails: false }));

vi.mock("@/lib/auth/session", () => ({
  getSessionUserFromCookies: async () => auth.user,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`unexpected redirect to ${url}`);
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/lib/auth/provision", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/provision")>();
  return {
    ...actual,
    provisionUser: async (user: { id?: string; email?: string | null }) => {
      if (provision.fails) throw new Error("provisioning unavailable");
      return actual.provisionUser(user);
    },
  };
});

import DashboardPage from "@/app/dashboard/page";
import UsagePage from "@/app/dashboard/usage/page";
import { provisionUser } from "@/lib/auth/provision";

async function seedUser() {
  const { db } = await freshDb();
  const [user] = await db
    .insert(users)
    .values({ id: "user-1", email: "new.person@example.com", name: null })
    .returning();
  auth.user = { id: user.id, email: user.email, name: user.name };
  return db;
}

function loadDashboard() {
  return DashboardPage({ searchParams: Promise.resolve({}) });
}

// #138: provisioning runs in Auth.js's createUser event, so the first
// authenticated view is the first place a half-created account can be seen.
describe("first-run dashboard (#138)", () => {
  it("provisions a missing organization on the way in and shows the dashboard", async () => {
    provision.fails = false;
    const db = await seedUser();
    const html = renderToStaticMarkup(await loadDashboard());

    expect(html).toContain("Dashboard");
    expect(html).not.toContain("Your account is not ready yet");
    const created = await db.select().from(organizations);
    expect(created.map((org) => org.name)).toEqual(["Personal"]);
    expect(await db.select().from(memberships)).toHaveLength(1);
    expect((await db.select().from(projects)).map((row) => row.name)).toEqual([
      "Default",
    ]);
    expect(html).toContain("Personal");
  });

  it("renders a recoverable state instead of throwing when provisioning still fails", async () => {
    provision.fails = true;
    const db = await seedUser();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToStaticMarkup(await loadDashboard());

    expect(html).toContain("Your account is not ready yet");
    expect(html).toContain("the organization your account works in");
    expect(html).toContain("Reloading this page tries account setup again");
    expect(html).toContain("contact@speechrelay.online");
    expect(html).toContain('href="/dashboard"');
    expect(await db.select().from(organizations)).toHaveLength(0);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("does not create a second organization when provisioning runs twice", async () => {
    provision.fails = false;
    const db = await seedUser();
    await provisionUser(auth.user!);
    await provisionUser(auth.user!);

    expect(
      (await db.select().from(organizations)).map((org) => org.slug),
    ).toEqual(["new-person"]);
    expect(await db.select().from(projects)).toHaveLength(1);
  });

  it("renders the recoverable state on the usage page too, not a throw", async () => {
    provision.fails = true;
    await seedUser();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToStaticMarkup(
      await UsagePage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain("Your account is not ready yet");
    expect(html).toContain("the organization your account works in");
    logged.mockRestore();
  });

  it("renders the same recoverable state when the project is missing", async () => {
    provision.fails = false;
    const db = await seedUser();
    const [org] = await db
      .insert(organizations)
      .values({ name: "Personal", slug: "personal" })
      .returning();
    await db
      .insert(memberships)
      .values({ organizationId: org.id, userId: auth.user!.id, role: "owner" });

    const html = renderToStaticMarkup(await loadDashboard());

    expect(html).toContain("Your account is not ready yet");
    expect(html).toContain("the project your account keeps its keys in");
    expect(await db.select().from(projects)).toHaveLength(0);
  });
});
