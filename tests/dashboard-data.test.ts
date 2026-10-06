import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  apiKeys,
  memberships,
  organizations,
  projects,
  users,
} from "@/db/schema";
import { listApiProjects, listKeys } from "@/lib/dashboard/data";
import { listUsageKeys } from "@/lib/dashboard/usage";
import { freshDb } from "./helpers/db";

describe("dashboard data", () => {
  it("checks project membership in the same query that lists keys", async () => {
    const { db } = await freshDb();
    await db.insert(users).values([
      { id: "user-a", email: "dashboard-a@example.test" },
      { id: "user-b", email: "dashboard-b@example.test" },
    ]);
    const [organizationA, organizationB] = await db
      .insert(organizations)
      .values([
        { name: "Dashboard A", slug: "dashboard-a" },
        { name: "Dashboard B", slug: "dashboard-b" },
      ])
      .returning();
    if (!organizationA || !organizationB) throw new Error("seed orgs");
    const [projectA, projectB] = await db
      .insert(projects)
      .values([
        { organizationId: organizationA.id, name: "Project A", slug: "a" },
        { organizationId: organizationB.id, name: "Project B", slug: "b" },
      ])
      .returning();
    if (!projectA || !projectB) throw new Error("seed projects");
    await db.insert(memberships).values([
      { organizationId: organizationA.id, userId: "user-a", role: "member" },
      { organizationId: organizationB.id, userId: "user-b", role: "member" },
    ]);
    await db.insert(apiKeys).values({
      keyId: "dashboard-key-a",
      projectId: projectA.id,
      label: "Project A key",
      salt: "salt-a",
      digest: "digest-a",
      createdAt: new Date("2026-09-19T00:00:00.000Z"),
    });

    const userA = {
      id: "user-a",
      email: "dashboard-a@example.test",
      name: null,
    };
    await expect(listKeys(userA, projectA.id)).resolves.toMatchObject([
      { key_id: "dashboard-key-a", project_id: projectA.id },
    ]);
    await expect(listKeys(userA, projectB.id)).resolves.toBeNull();
  });

  // #328: the project the first playground token creates holds playground
  // grants, so it is neither offered as an API project nor named like one.
  it("keeps the internal Playground project out of the API project list", async () => {
    const { db } = await freshDb();
    await db.insert(users).values({ id: "user", email: "p@example.test" });
    const [organization] = await db
      .insert(organizations)
      .values({ name: "Personal", slug: "personal" })
      .returning();
    if (!organization) throw new Error("seed org");
    await db.insert(projects).values([
      { organizationId: organization.id, name: "Default", slug: "default" },
      {
        organizationId: organization.id,
        name: "Playground",
        slug: "playground",
      },
    ]);
    await db.insert(memberships).values({
      organizationId: organization.id,
      userId: "user",
      role: "owner",
    });
    const user = { id: "user", email: "p@example.test", name: null };

    const listed = await listApiProjects(user, organization.id);
    expect(listed.map((project) => project.name)).toEqual(["Default"]);

    const directory = await mkdtemp(join(tmpdir(), "srk-usage-"));
    process.env.KEYSTORE_BACKEND = "file";
    process.env.KEYSTORE_FILE_PATH = join(directory, "keys.json");
    await writeFile(process.env.KEYSTORE_FILE_PATH, "[]");
    const usage = await listUsageKeys(user, organization.id);
    expect(usage.projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "API project: Default" }),
        // The flag the Usage page folds ended grants by (#327).
        expect.objectContaining({ name: "Playground", playground: true }),
        { id: null, name: "Unattributed" },
      ]),
    );
    expect(usage.projects).toHaveLength(3);
    expect(
      usage.projects.find((project) => project.name !== "Playground")
        ?.playground,
    ).toBeUndefined();
  });
});
