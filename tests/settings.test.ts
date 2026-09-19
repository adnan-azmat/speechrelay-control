import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { GET, PUT } from "@/app/api/settings/retention/route";
import {
  accounts,
  memberships,
  organizations,
  playgroundSettings,
  projects,
  sessions,
  users,
} from "@/db/schema";
import {
  API_DEFAULT_RETENTION_SECONDS,
  PLAYGROUND_DEFAULT_RETENTION_SECONDS,
  RETENTION_CHOICES,
} from "@/lib/retention";
import { freshDb } from "./helpers/db";

function request(body?: unknown, token?: string) {
  return new Request("https://control.example/api/settings/retention", {
    method: body === undefined ? "GET" : "PUT",
    headers: {
      origin: "https://control.example",
      ...(token ? { cookie: `authjs.session-token=${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function bodyOf(response: Response) {
  return [response.status, await response.text()] as const;
}

async function seed() {
  const { db } = await freshDb();
  await db.insert(users).values([
    { id: "user-a", email: "a@example.test" },
    { id: "user-b", email: "b@example.test" },
  ]);
  await db.insert(accounts).values([
    {
      userId: "user-a",
      type: "oauth",
      provider: "github",
      providerAccountId: "account-a",
    },
    {
      userId: "user-b",
      type: "oauth",
      provider: "github",
      providerAccountId: "account-b",
    },
  ]);
  const [organizationA, organizationB] = await db
    .insert(organizations)
    .values([
      { name: "Organization A", slug: "organization-a" },
      { name: "Organization B", slug: "organization-b" },
    ])
    .returning();
  if (!organizationA || !organizationB) throw new Error("seed organizations");
  const [projectA, projectB] = await db
    .insert(projects)
    .values([
      {
        organizationId: organizationA.id,
        name: "Project A",
        slug: "project-a",
        contentRetentionSeconds: 604800,
      },
      {
        organizationId: organizationB.id,
        name: "Project B",
        slug: "project-b",
      },
    ])
    .returning();
  if (!projectA || !projectB) throw new Error("seed projects");
  await db.insert(memberships).values([
    { organizationId: organizationA.id, userId: "user-a", role: "member" },
    { organizationId: organizationB.id, userId: "user-b", role: "member" },
  ]);
  await db.insert(sessions).values([
    {
      sessionToken: "token-a",
      userId: "user-a",
      expires: new Date("2030-01-01T00:00:00.000Z"),
    },
  ]);
  return { db, projectA, projectB };
}

describe("retention settings", () => {
  it("refuses foreign and missing origins before changing settings", async () => {
    const { db } = await seed();
    const body = { surface: "playground", retention_seconds: 0 };
    const foreign = new Request(
      "https://control.example/api/settings/retention",
      {
        method: "PUT",
        headers: {
          origin: "https://attacker.example",
          cookie: "authjs.session-token=token-a",
        },
        body: JSON.stringify(body),
      },
    );
    const missing = new Request(
      "https://control.example/api/settings/retention",
      {
        method: "PUT",
        headers: { cookie: "authjs.session-token=token-a" },
        body: JSON.stringify(body),
      },
    );
    expect((await PUT(foreign)).status).toBe(403);
    expect((await PUT(missing)).status).toBe(403);
    expect(await db.select().from(playgroundSettings)).toEqual([]);
  });

  it("refuses an unauthenticated caller", async () => {
    await seed();
    expect((await GET(request())).status).toBe(401);
    expect(
      (await PUT(request({ surface: "playground", retention_seconds: 0 })))
        .status,
    ).toBe(401);
  });

  it("reports the decided defaults before anything is set", async () => {
    const { projectB } = await seed();
    const body = (await (await GET(request(undefined, "token-a"))).json()) as {
      playground_retention_seconds: number;
      projects: Array<{ project_id: string; retention_seconds: number }>;
    };
    expect(body.playground_retention_seconds).toBe(
      PLAYGROUND_DEFAULT_RETENTION_SECONDS,
    );
    // Only the caller's own project is listed, and its seeded value is returned.
    expect(body.projects.map((project) => project.retention_seconds)).toEqual([
      604800,
    ]);
    expect(
      body.projects.some((project) => project.project_id === projectB.id),
    ).toBe(false);
  });

  it("round-trips every choice for the playground", async () => {
    await seed();
    for (const seconds of RETENTION_CHOICES) {
      const put = await PUT(
        request(
          { surface: "playground", retention_seconds: seconds },
          "token-a",
        ),
      );
      expect(put.status).toBe(200);
      const body = (await (
        await GET(request(undefined, "token-a"))
      ).json()) as { playground_retention_seconds: number };
      expect(body.playground_retention_seconds).toBe(seconds);
    }
  });

  it("round-trips every choice for a project the caller belongs to", async () => {
    const { db, projectA } = await seed();
    for (const seconds of RETENTION_CHOICES) {
      const put = await PUT(
        request(
          {
            surface: "api",
            project_id: projectA.id,
            retention_seconds: seconds,
          },
          "token-a",
        ),
      );
      expect(put.status).toBe(200);
      const [row] = await db
        .select({ value: projects.contentRetentionSeconds })
        .from(projects)
        .where(eq(projects.id, projectA.id));
      expect(row?.value).toBe(seconds);
    }
  });

  it("rejects a value outside the decided set and leaves the stored value alone", async () => {
    const { db } = await seed();
    await PUT(
      request({ surface: "playground", retention_seconds: 604800 }, "token-a"),
    );
    for (const bad of [3600, -1, 1, 7776001, "30", null, 2592000.5]) {
      const response = await PUT(
        request({ surface: "playground", retention_seconds: bad }, "token-a"),
      );
      expect(response.status).toBe(400);
    }
    const [row] = await db
      .select({ value: playgroundSettings.retentionSeconds })
      .from(playgroundSettings);
    // The point of this assertion is that a refused write changed nothing.
    expect(row?.value).toBe(604800);
  });

  it("rejects a malformed body and an unknown surface", async () => {
    await seed();
    const bodies = [
      {},
      { surface: "playground" },
      { surface: "elsewhere", retention_seconds: 604800 },
      // surface api without a project_id has nothing to apply to.
      { surface: "api", retention_seconds: 604800 },
      { surface: "api", project_id: 7, retention_seconds: 604800 },
    ];
    for (const body of bodies) {
      expect((await PUT(request(body, "token-a"))).status).toBe(400);
    }
    const invalidJson = new Request(
      "https://control.example/api/settings/retention",
      {
        method: "PUT",
        headers: {
          origin: "https://control.example",
          cookie: "authjs.session-token=token-a",
        },
        body: "{not json",
      },
    );
    expect((await PUT(invalidJson)).status).toBe(400);
  });

  it("makes an unreachable project indistinguishable from one that does not exist", async () => {
    const { projectB } = await seed();
    const notMine = await PUT(
      request(
        {
          surface: "api",
          project_id: projectB.id,
          retention_seconds: 604800,
        },
        "token-a",
      ),
    );
    const neverExisted = await PUT(
      request(
        {
          surface: "api",
          project_id: "00000000-0000-4000-8000-000000000000",
          retention_seconds: 604800,
        },
        "token-a",
      ),
    );
    // Equality, not "both are 404": a difference here is an existence oracle
    // over other accounts' project ids.
    expect(await bodyOf(notMine)).toEqual(await bodyOf(neverExisted));
  });

  it("does not write to a project the caller cannot reach", async () => {
    const { db, projectB } = await seed();
    await PUT(
      request(
        {
          surface: "api",
          project_id: projectB.id,
          retention_seconds: 7776000,
        },
        "token-a",
      ),
    );
    const [row] = await db
      .select({ value: projects.contentRetentionSeconds })
      .from(projects)
      .where(eq(projects.id, projectB.id));
    expect(row?.value).toBe(API_DEFAULT_RETENTION_SECONDS);
  });

  it("offers exactly four choices and no others", async () => {
    // Exact, not arrayContaining: containment would pass a fifth option, and
    // a free-form number of days is the thing this set exists to forbid.
    expect([...RETENTION_CHOICES]).toEqual([0, 604800, 2592000, 7776000]);
  });
});
