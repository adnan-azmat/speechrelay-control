import { describe, expect, it } from "vitest";
import {
  organizations,
  playgroundSettings,
  projects,
  storedSessions,
} from "@/db/schema";
import {
  isRetentionChoice,
  effectiveExpiresAt,
  parseRetentionChoice,
  RETENTION_CHOICES,
} from "@/lib/retention";
import { freshDb } from "./helpers/db";

async function insertOrganization() {
  const { db } = await freshDb();
  const organization = (
    await db
      .insert(organizations)
      .values({ name: "Retention", slug: "retention" })
      .returning()
  )[0];
  if (!organization) throw new Error("insert organization");
  return { db, organization };
}

async function insertProject() {
  const { db, organization } = await insertOrganization();
  const project = (
    await db
      .insert(projects)
      .values({
        organizationId: organization.id,
        name: "Retention API",
        slug: "retention-api",
      })
      .returning()
  )[0];
  if (!project) throw new Error("insert project");
  return { db, project };
}

function storedSessionValues() {
  return {
    sessionId: "stored-session",
    surface: "playground",
    keyId: "playground-key",
    provider: "github",
    providerAccountId: "account-1",
    mode: "transcribe",
    startedAt: new Date("2026-09-07T00:00:00.000Z"),
    endedAt: new Date("2026-09-07T00:01:00.000Z"),
    retentionSeconds: 604800,
    expiresAt: new Date("2026-09-14T00:00:00.000Z"),
  };
}

async function expectConstraint(
  query: Promise<unknown>,
  constraintName: string,
) {
  await expect(query).rejects.toMatchObject({
    cause: { message: expect.stringMatching(constraintName) },
  });
}

describe("retention choices", () => {
  it("uses the earlier of the stored and current retention expiries", () => {
    const startedAt = new Date("2026-01-01T00:00:00.000Z");
    const storedExpiresAt = new Date("2026-01-31T00:00:00.000Z");
    expect(effectiveExpiresAt(startedAt, storedExpiresAt, 7776000)).toEqual(
      new Date("2026-01-31T00:00:00.000Z"),
    );
    expect(effectiveExpiresAt(startedAt, storedExpiresAt, 604800)).toEqual(
      new Date("2026-01-08T00:00:00.000Z"),
    );
  });

  it.each(RETENTION_CHOICES)(
    "parses %i as a number and decimal string",
    (choice) => {
      expect(parseRetentionChoice(choice)).toBe(choice);
      expect(parseRetentionChoice(String(choice))).toBe(choice);
    },
  );

  it.each([
    86400,
    100,
    7776001,
    -604800,
    0.5,
    Number.NaN,
    Infinity,
    -Infinity,
    "30 days",
    "7e5",
    "0x0",
    " 604800 ",
    "",
    null,
    undefined,
    true,
    [],
    [604800],
    {},
  ])("returns null for %o", (value) => {
    expect(parseRetentionChoice(value)).toBeNull();
  });

  it("agrees with the fixed choice set", () => {
    for (const choice of RETENTION_CHOICES) {
      expect(isRetentionChoice(choice)).toBe(true);
    }
    expect(isRetentionChoice(86400)).toBe(false);
  });
});

describe("retention database gates", () => {
  it("rejects a project retention duration outside the fixed choices", async () => {
    const { db, organization } = await insertOrganization();
    await expectConstraint(
      db.insert(projects).values({
        organizationId: organization.id,
        name: "Invalid project",
        slug: "invalid-project",
        contentRetentionSeconds: 86400,
      }),
      "projects_content_retention_choice",
    );
  });

  it("rejects a playground setting retention duration outside the fixed choices", async () => {
    const { db } = await freshDb();
    await expectConstraint(
      db.insert(playgroundSettings).values({
        provider: "github",
        providerAccountId: "account-1",
        retentionSeconds: 86400,
      }),
      "playground_settings_retention_choice",
    );
  });

  it("rejects a stored session with an Off retention duration", async () => {
    const { db } = await freshDb();
    await expectConstraint(
      db.insert(storedSessions).values({
        ...storedSessionValues(),
        retentionSeconds: 0,
      }),
      "stored_sessions_retention_choice",
    );
  });

  it("rejects stored sessions with a mismatched playground or API owner", async () => {
    const { db, project } = await insertProject();
    await expectConstraint(
      db.insert(storedSessions).values({
        ...storedSessionValues(),
        projectId: project.id,
      }),
      "stored_sessions_owner_shape",
    );
    await expectConstraint(
      db.insert(storedSessions).values({
        ...storedSessionValues(),
        sessionId: "api-session",
        surface: "api",
        projectId: project.id,
      }),
      "stored_sessions_owner_shape",
    );
  });

  it("uses the decided API and playground defaults", async () => {
    const { db, organization } = await insertOrganization();
    const project = (
      await db
        .insert(projects)
        .values({
          organizationId: organization.id,
          name: "Default project",
          slug: "default-project",
        })
        .returning()
    )[0];
    const setting = (
      await db
        .insert(playgroundSettings)
        .values({ provider: "google", providerAccountId: "account-2" })
        .returning()
    )[0];
    expect(project?.contentRetentionSeconds).toBe(0);
    expect(setting?.retentionSeconds).toBe(2592000);
  });
});
