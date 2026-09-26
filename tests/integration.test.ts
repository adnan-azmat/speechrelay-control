import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { freshDb } from "./helpers/db";
import {
  apiKeys,
  keyProjections,
  memberships,
  organizations,
  plans,
  projects,
  sessions,
  users,
} from "@/db/schema";
import { GET as orgsGet } from "@/app/api/orgs/route";
import { GET as projectsGet } from "@/app/api/projects/route";
import {
  GET as keysGet,
  POST as issue,
} from "@/app/api/projects/[projectId]/keys/route";
import { POST as revoke } from "@/app/api/keys/[keyId]/revoke/route";
import { createUser } from "@/lib/auth/provision";
import * as keyStore from "@/lib/keystore";
import { FileKeyStore } from "@/lib/keystore/file-store";
import { TableKeyStore } from "@/lib/keystore/table-store";
import { offlineTableClient, tableError } from "./helpers/table-transport";
const run = promisify(execFile);
afterEach(() => {
  delete process.env.API_ACCESS_PLAN_CODES;
  delete process.env.KEYSTORE_FILE_PATH;
  delete process.env.KEYSTORE_BACKEND;
});
async function seed() {
  process.env.API_ACCESS_PLAN_CODES = "free";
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
  const project = (
    await db
      .insert(projects)
      .values({ organizationId: org.id, name: "P", slug: "p" })
      .returning()
  )[0];
  if (!project) throw new Error("seed project");
  await db.insert(sessions).values({
    sessionToken: "live",
    userId: "u1",
    expires: new Date(Date.now() + 60_000),
  });
  return { db, org, project };
}
const req = (url: string, init?: RequestInit) =>
  new Request(url, {
    ...init,
    headers: {
      origin: new URL(url).origin,
      cookie: "authjs.session-token=live",
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
describe("migrations and routes", () => {
  it("refuses issuance while the API access setting is empty", async () => {
    const { project } = await seed();
    delete process.env.API_ACCESS_PLAN_CODES;
    const response = (await issue(
      req("http://x", {
        method: "POST",
        body: JSON.stringify({ label: "closed" }),
      }),
      { params: Promise.resolve({ projectId: project.id }) },
    )) as Response;
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "api_access_closed",
        message: "API access isn't open yet. Join the waitlist.",
      },
    });
  });

  it("migrates and seeds plans", async () => {
    const { db } = await freshDb();
    expect(
      (await db.select({ code: plans.code }).from(plans))
        .map((x) => x.code)
        .sort(),
    ).toEqual(["free", "scale", "starter"]);
  });
  it("returns 401/400 and expired sessions are unauthenticated", async () => {
    const { project, db } = await seed();
    expect(
      (
        (await issue(
          new Request("http://x", {
            method: "POST",
            headers: { origin: "http://x" },
            body: "{}",
          }),
          { params: Promise.resolve({ projectId: project.id }) },
        )) as Response
      ).status,
    ).toBe(401);
    expect(
      (
        (await issue(req("http://x", { method: "POST", body: "{}" }), {
          params: Promise.resolve({ projectId: project.id }),
        })) as Response
      ).status,
    ).toBe(400);
    await db
      .update(sessions)
      .set({ expires: new Date(0) })
      .where(eq(sessions.sessionToken, "live"));
    expect(((await orgsGet(req("http://x"))) as Response).status).toBe(401);
  });
  it("returns only the caller's organisations and projects", async () => {
    const { db, org, project } = await seed();
    await db.insert(users).values({ id: "u2", email: "two@example.test" });
    const otherOrg = (
      await db
        .insert(organizations)
        .values({ name: "Two", slug: "two", planCode: "scale" })
        .returning()
    )[0];
    if (!otherOrg) throw new Error("seed other org");
    await db
      .insert(memberships)
      .values({ organizationId: otherOrg.id, userId: "u2", role: "member" });
    const otherProject = (
      await db
        .insert(projects)
        .values({ organizationId: otherOrg.id, name: "Other", slug: "other" })
        .returning()
    )[0];
    if (!otherProject) throw new Error("seed other project");

    const orgs = (await (await orgsGet(req("http://x")))!.json()) as Array<{
      id: string;
      plan_code: string;
    }>;
    expect(orgs).toEqual([
      expect.objectContaining({ id: org.id, plan_code: "free" }),
    ]);
    const projectRows = (await (await projectsGet(
      req(`http://x?org=${org.id}`),
    ))!.json()) as Array<{ id: string; organization_id: string }>;
    expect(projectRows).toEqual([
      expect.objectContaining({ id: project.id, organization_id: org.id }),
    ]);
    expect(projectRows.map((item) => item.id)).not.toContain(otherProject.id);
  });
  it("treats malformed session cookies as unauthenticated", async () => {
    await seed();
    const response = await orgsGet(
      new Request("http://x", {
        headers: { cookie: "authjs.session-token=%" },
      }),
    );
    expect(response!.status).toBe(401);
  });
  it("hides projects from non-members", async () => {
    const { project, db } = await seed();
    await db.insert(users).values({ id: "u2", email: "two@example.test" });
    await db
      .update(sessions)
      .set({ userId: "u2" })
      .where(eq(sessions.sessionToken, "live"));
    expect(
      (
        (await issue(
          req("http://x", {
            method: "POST",
            body: JSON.stringify({ label: "x" }),
          }),
          { params: Promise.resolve({ projectId: project.id }) },
        )) as Response
      ).status,
    ).toBe(404);
  });
  it("accepts secure session cookies and rejects unknown session cookies", async () => {
    const { project } = await seed();
    const directory = await mkdtemp(join(tmpdir(), "srk-cookie-"));
    process.env.KEYSTORE_FILE_PATH = join(directory, "keys.json");
    const secure = await issue(
      req("http://x", {
        method: "POST",
        body: JSON.stringify({ label: "secure" }),
        headers: { cookie: "__Secure-authjs.session-token=live" },
      }),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    expect(secure!.status).toBe(201);
    const unknown = await issue(
      req("http://x", {
        method: "POST",
        body: JSON.stringify({ label: "unknown" }),
        headers: { cookie: "authjs.session-token=missing" },
      }),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    expect(unknown!.status).toBe(401);
  });
  it("enforces label limits and never leaks key material from the list", async () => {
    const { project } = await seed();
    const directory = await mkdtemp(join(tmpdir(), "srk-list-"));
    process.env.KEYSTORE_FILE_PATH = join(directory, "keys.json");
    expect(
      (await issue(
        req("http://x", {
          method: "POST",
          body: JSON.stringify({ label: "a".repeat(65) }),
        }),
        { params: Promise.resolve({ projectId: project.id }) },
      ))!.status,
    ).toBe(400);
    expect(
      (await issue(
        req("http://x", {
          method: "POST",
          body: JSON.stringify({ label: "a".repeat(64) }),
        }),
        { params: Promise.resolve({ projectId: project.id }) },
      ))!.status,
    ).toBe(201);
    const listed = await keysGet(req("http://x"), {
      params: Promise.resolve({ projectId: project.id }),
    });
    const serialized = await listed!.text();
    expect(serialized).not.toContain("salt");
    expect(serialized).not.toContain("digest");
    expect(serialized).not.toContain("srk_");
  });
  it("writes durable keys with unrestricted, non-expiring record fields", async () => {
    const { project } = await seed();
    const directory = await mkdtemp(join(tmpdir(), "srk-durable-"));
    const path = join(directory, "keys.json");
    process.env.KEYSTORE_FILE_PATH = path;
    expect(
      (await issue(
        req("http://x", {
          method: "POST",
          body: JSON.stringify({ label: "durable" }),
        }),
        { params: Promise.resolve({ projectId: project.id }) },
      ))!.status,
    ).toBe(201);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual([
      expect.objectContaining({
        expires_at: null,
        scopes: "",
        project_id: project.id,
      }),
    ]);
  });
  it("revocation is idempotent and organisation deletion cascades", async () => {
    const { db, org, project } = await seed();
    const directory = await mkdtemp(join(tmpdir(), "srk-revoke-"));
    process.env.KEYSTORE_FILE_PATH = join(directory, "keys.json");
    const issued = await issue(
      req("http://x", {
        method: "POST",
        body: JSON.stringify({ label: "revoke" }),
      }),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    const { key_id: keyId } = (await issued!.json()) as { key_id: string };
    const revokeRequest = () =>
      revoke(req("http://x", { method: "POST" }), {
        params: Promise.resolve({ keyId }),
      });
    expect((await revokeRequest())!.status).toBe(200);
    const firstDatabaseRecord = (
      await db.select().from(apiKeys).where(eq(apiKeys.keyId, keyId))
    )[0];
    const firstStoreRecord = (
      JSON.parse(
        await readFile(join(directory, "keys.json"), "utf8"),
      ) as Array<{
        key_id: string;
        revoked_at: string | null;
      }>
    ).find((record) => record.key_id === keyId);
    expect((await revokeRequest())!.status).toBe(200);
    const secondDatabaseRecord = (
      await db.select().from(apiKeys).where(eq(apiKeys.keyId, keyId))
    )[0];
    const secondStoreRecord = (
      JSON.parse(
        await readFile(join(directory, "keys.json"), "utf8"),
      ) as Array<{
        key_id: string;
        revoked_at: string | null;
      }>
    ).find((record) => record.key_id === keyId);
    expect(secondDatabaseRecord?.revokedAt).toEqual(
      firstDatabaseRecord?.revokedAt,
    );
    expect(secondStoreRecord?.revoked_at).toEqual(firstStoreRecord?.revoked_at);
    await db.delete(organizations).where(eq(organizations.id, org.id));
    expect(await db.select().from(memberships)).toEqual([]);
    expect(await db.select().from(projects)).toEqual([]);
    expect(await db.select().from(apiKeys)).toEqual([]);
  });
});
describe("key-store failure logs (#217)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The Table service echoes a rejected entity; none of it may be logged.
  const echoed = { salt: "5e".repeat(16), digest: "d1".repeat(32) };
  function rejectingStore() {
    vi.spyOn(keyStore, "getKeyStore").mockResolvedValue(
      new TableKeyStore(
        offlineTableClient(() => ({
          status: 400,
          body: tableError("InvalidInput", JSON.stringify(echoed)),
        })).client,
      ),
    );
    return vi.spyOn(console, "error").mockImplementation(() => {});
  }
  const leaked = (text: string) =>
    Object.entries(echoed)
      .filter(([, value]) => text.includes(value))
      .map(([name]) => name);

  it("issuance logs the class and leaves the key to be revoked", async () => {
    const { db, project } = await seed();
    const logged = rejectingStore();
    const response = (await issue(
      req("http://x", { method: "POST", body: JSON.stringify({ label: "k" }) }),
      { params: Promise.resolve({ projectId: project.id }) },
    )) as Response;
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(logged.mock.calls).toEqual([
      ["api_key_issue_failed", { class: "rejected", status: 400 }],
    ]);
    expect(leaked(JSON.stringify(logged.mock.calls) + body)).toEqual([]);
    // The create may have landed, so the key is revoked, never retried; the
    // revoke failed too, so it waits for the repair pass (#217).
    const [key] = await db.select().from(apiKeys);
    expect(key?.revokedAt).toBeNull();
    expect(await db.select().from(keyProjections)).toEqual([
      expect.objectContaining({
        keyId: key?.keyId,
        state: "revoke_pending",
        attempts: 1,
        lastErrorClass: "rejected",
      }),
    ]);
  });

  it("revocation logs the class and leaves the key active", async () => {
    const { db, project } = await seed();
    const keyId = "b".repeat(16);
    await db.insert(apiKeys).values({
      keyId,
      projectId: project.id,
      label: "k",
      salt: "00".repeat(16),
      digest: "11".repeat(32),
      createdAt: new Date(),
      createdByUserId: "u1",
    });
    const logged = rejectingStore();
    const response = (await revoke(req("http://x", { method: "POST" }), {
      params: Promise.resolve({ keyId }),
    })) as Response;
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(body)).toEqual({
      error: { code: "projection_failed", message: "Unable to revoke key" },
    });
    expect(logged.mock.calls).toEqual([
      ["api_key_revoke_failed", { class: "rejected", status: 400 }],
    ]);
    expect(leaked(JSON.stringify(logged.mock.calls) + body)).toEqual([]);
    const [row] = await db.select().from(apiKeys);
    expect(row?.revokedAt).toBeNull();
    const [projection] = await db.select().from(keyProjections);
    expect(projection?.state).toBe("revoke_pending");
  });
});
describe("first-login provisioning", () => {
  it("creates an owner organisation and default project", async () => {
    const { db } = await freshDb();
    await db.insert(users).values({ id: "u1", email: "hello@example.test" });
    await createUser({ user: { id: "u1", email: "hello@example.test" } });
    const org = (await db.select().from(organizations))[0];
    expect(org).toEqual(expect.objectContaining({ slug: "hello" }));
    expect(
      await db.select().from(memberships).where(eq(memberships.userId, "u1")),
    ).toEqual([
      expect.objectContaining({ organizationId: org?.id, role: "owner" }),
    ]);
    expect(
      await db
        .select()
        .from(projects)
        .where(eq(projects.organizationId, org!.id)),
    ).toEqual([expect.objectContaining({ name: "Default", slug: "default" })]);
  });

  it("retries a colliding organisation slug", async () => {
    const { db } = await freshDb();
    await db.insert(users).values({ id: "u1", email: "hello@example.test" });
    await db.insert(users).values({ id: "u2", email: "hello@other.test" });
    await createUser({ user: { id: "u1", email: "hello@example.test" } });
    await createUser({ user: { id: "u2", email: "hello@other.test" } });
    expect(
      (await db.select({ slug: organizations.slug }).from(organizations))
        .map((org) => org.slug)
        .sort(),
    ).toEqual(["hello", "hello-1"]);
  });
});
describe("worker interop", () => {
  it("verifies issued keys and documents file unknown-field loss", async () => {
    const { db, project } = await seed();
    const directory = await mkdtemp(join(tmpdir(), "srk-"));
    const file = join(directory, "keys.json");
    process.env.KEYSTORE_FILE_PATH = file;
    const response = await issue(
      req("http://x", {
        method: "POST",
        body: JSON.stringify({ label: "interop" }),
      }),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    expect(response).toBeDefined();
    expect(response!.status).toBe(201);
    const issued = (await response!.json()) as {
      token: string;
      key_id: string;
    };
    const verify = async (token: string) =>
      (
        await run(
          "python3",
          [
            "-c",
            "import asyncio,importlib.util,sys; s=importlib.util.spec_from_file_location('k','interop/dicon_serve_keystore.py');m=importlib.util.module_from_spec(s);sys.modules['k']=m;s.loader.exec_module(m);r=asyncio.run(m.FileKeyStore(sys.argv[1],track_last_used=False).verify(sys.argv[2]));print('ok' if r else 'no')",
            file,
            token,
          ],
          { cwd: process.cwd() },
        )
      ).stdout.trim();
    expect(await verify(issued.token)).toBe("ok");
    const alteredLastCharacter = issued.token.endsWith("a") ? "b" : "a";
    expect(
      await verify(`${issued.token.slice(0, -1)}${alteredLastCharacter}`),
    ).toBe("no");
    expect(
      await verify(`srk_aaaaaaaaaaaaaaaa_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`),
    ).toBe("no");
    await db.insert(users).values({ id: "u2", email: "two@example.test" });
    const otherOrg = (
      await db
        .insert(organizations)
        .values({ name: "Two", slug: "two" })
        .returning()
    )[0];
    if (!otherOrg) throw new Error("seed other org");
    await db
      .insert(memberships)
      .values({ organizationId: otherOrg.id, userId: "u2", role: "member" });
    const otherProject = (
      await db
        .insert(projects)
        .values({ organizationId: otherOrg.id, name: "Other", slug: "other" })
        .returning()
    )[0];
    if (!otherProject) throw new Error("seed other project");
    await db
      .update(sessions)
      .set({ userId: "u2" })
      .where(eq(sessions.sessionToken, "live"));
    const otherResponse = await issue(
      req("http://x", {
        method: "POST",
        body: JSON.stringify({ label: "other-org" }),
      }),
      { params: Promise.resolve({ projectId: otherProject.id }) },
    );
    const otherIssued = (await otherResponse!.json()) as {
      token: string;
      key_id: string;
    };
    await db
      .update(sessions)
      .set({ userId: "u1" })
      .where(eq(sessions.sessionToken, "live"));
    expect(
      (await revoke(req("http://x", { method: "POST" }), {
        params: Promise.resolve({ keyId: otherIssued.key_id }),
      }))!.status,
    ).toBe(404);
    expect(await verify(otherIssued.token)).toBe("ok");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const raw = JSON.parse(await readFile(file, "utf8")) as Array<
      Record<string, unknown>
    >;
    raw[0]!.plan_code = "free";
    await (
      await import("node:fs/promises")
    ).writeFile(file, JSON.stringify(raw));
    expect(await verify(issued.token)).toBe("ok");
    await revoke(req("http://x", { method: "POST" }), {
      params: Promise.resolve({ keyId: issued.key_id }),
    });
    expect(await verify(issued.token)).toBe("no");
    const after = JSON.parse(await readFile(file, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(after[0]!.plan_code).toBeUndefined();
  });

  it("the worker reads a revocation-only entry as no key (#217)", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "srk-fence-")), "keys.json");
    const keyId = "f".repeat(16);
    await new FileKeyStore(file).revoke(
      keyId,
      "2026-09-26T09:30:00.000000+00:00",
    );
    const { stdout } = await run(
      "python3",
      [
        "-c",
        "import asyncio,importlib.util,sys; s=importlib.util.spec_from_file_location('k','interop/dicon_serve_keystore.py');m=importlib.util.module_from_spec(s);sys.modules['k']=m;s.loader.exec_module(m);k=m.FileKeyStore(sys.argv[1],track_last_used=False);print(asyncio.run(k.verify(sys.argv[2])), len(asyncio.run(k.list_keys())))",
        file,
        `srk_${keyId}_${"a".repeat(32)}`,
      ],
      { cwd: process.cwd() },
    );
    expect(stdout.trim()).toBe("None 0");
  });
});
