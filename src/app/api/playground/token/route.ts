import { randomBytes } from "node:crypto";
import { and, count, eq, gt } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, memberships, projects } from "@/db/schema";
import { error } from "@/lib/http";
import {
  digest,
  formatTimestamp,
  generateToken,
  getKeyStore,
} from "@/lib/keystore";
import {
  getPlaygroundConfig,
  playgroundCorsHeaders,
  playgroundExpiresAt,
} from "@/lib/playground";
import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";

function disabledOrForbidden(request: Request) {
  const config = getPlaygroundConfig();
  if (!config) return { failure: new Response(null, { status: 404 }) };
  const origin = request.headers.get("origin");
  if (origin && origin !== config.origin) {
    return {
      failure: error("origin_not_allowed", "Origin is not allowed", 403),
    };
  }
  return { config };
}

export async function OPTIONS(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  if (request.headers.get("origin") !== access.config.origin) {
    return error("origin_not_allowed", "Origin is not allowed", 403);
  }
  return new Response(null, {
    status: 204,
    headers: playgroundCorsHeaders(access.config.origin),
  });
}

export async function POST(request: Request) {
  let access: ReturnType<typeof disabledOrForbidden>;
  try {
    access = disabledOrForbidden(request);
  } catch {
    return error(
      "configuration_error",
      "Invalid playground configuration",
      500,
    );
  }
  if ("failure" in access) return access.failure;
  const cors = playgroundCorsHeaders(access.config.origin);
  const user = await getSessionUser(request);
  if (!user)
    return Response.json(
      { error: { code: "unauthorized", message: "Unauthorized" } },
      { status: 401, headers: cors },
    );

  const db = getDb();
  const membership = (
    await db
      .select({ organizationId: memberships.organizationId })
      .from(memberships)
      .where(eq(memberships.userId, user.id))
  )[0];
  if (!membership) {
    return Response.json(
      { error: { code: "no_organization", message: "No organization" } },
      { status: 403, headers: cors },
    );
  }

  const issued = generateToken();
  const salt = randomBytes(16).toString("hex");
  const createdAt = new Date();
  const expiresAt = playgroundExpiresAt(
    createdAt,
    access.config.tokenTtlSeconds,
  );
  const stamp = formatTimestamp(createdAt);
  const expiresStamp = formatTimestamp(expiresAt);
  const record = {
    key_id: issued.keyId,
    label: "playground",
    created_at: stamp,
    revoked_at: null,
    last_used_at: null,
    quota_audio_seconds: access.config.audioSeconds,
    consumed_audio_seconds: 0,
    expires_at: expiresStamp,
    scopes: "asr",
    project_id: null as string | null,
    salt,
    digest: digest(salt, issued.secret),
  };
  try {
    const limited = await db.transaction(async (tx) => {
      await tx
        .insert(projects)
        .values({
          organizationId: membership.organizationId,
          name: "Playground",
          slug: "playground",
        })
        .onConflictDoNothing();
      const project = (
        await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.organizationId, membership.organizationId),
              eq(projects.slug, "playground"),
            ),
          )
      )[0];
      if (!project) throw new Error("playground project was not created");
      record.project_id = project.id;
      const since = new Date(createdAt.getTime() - 24 * 60 * 60 * 1000);
      const grants =
        (
          await tx
            .select({ value: count() })
            .from(apiKeys)
            .where(
              and(
                eq(apiKeys.projectId, project.id),
                eq(apiKeys.createdByUserId, user.id),
                gt(apiKeys.createdAt, since),
              ),
            )
        )[0]?.value ?? 0;
      if (grants >= access.config.grantsPerDay) return true;
      await tx.insert(apiKeys).values({
        keyId: issued.keyId,
        projectId: project.id,
        label: "playground",
        salt,
        digest: record.digest,
        createdAt,
        createdByUserId: user.id,
      });
      // This callback cannot protect against a PostgreSQL COMMIT failure after
      // put() succeeds. That rare failure can leave an authenticating store
      // record without an api_keys row; reconciliation remains manual.
      await (await getKeyStore()).put(record);
      return false;
    });
    if (limited) {
      return Response.json(
        {
          error: {
            code: "playground_grant_limit",
            message: "Playground grant limit reached",
          },
        },
        {
          status: 429,
          headers: new Headers({
            ...Object.fromEntries(cors),
            "Retry-After": "86400",
          }),
        },
      );
    }
  } catch {
    return Response.json(
      { error: { code: "projection_failed", message: "Unable to issue key" } },
      { status: 500, headers: cors },
    );
  }
  return Response.json(
    { token: issued.token, expires_at: expiresStamp },
    { status: 201, headers: cors },
  );
}
