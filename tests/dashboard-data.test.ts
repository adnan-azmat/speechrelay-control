import { describe, expect, it } from "vitest";
import {
  apiKeys,
  memberships,
  organizations,
  projects,
  users,
} from "@/db/schema";
import { listKeys } from "@/lib/dashboard/data";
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
});
