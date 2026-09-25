import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { accountDeletions, apiKeys, users } from "@/db/schema";
import { memberProject } from "@/lib/routes";
import { classifyFailure } from "@/lib/errors";
import { error } from "@/lib/http";
import {
  digest,
  formatTimestamp,
  generateToken,
  getKeyStore,
} from "@/lib/keystore";
import { apiAccessForPlan } from "@/lib/api-access";
import { requestOriginFailure } from "@/lib/request-origin";
export const runtime = "nodejs";

class AccountDeletionInProgress extends Error {}
export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const access = await memberProject(request, projectId);
  if ("failure" in access) return access.failure;
  const rows = await getDb()
    .select({
      key_id: apiKeys.keyId,
      project_id: apiKeys.projectId,
      label: apiKeys.label,
      created_at: apiKeys.createdAt,
      revoked_at: apiKeys.revokedAt,
      last_used_at: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.projectId, projectId))
    .orderBy(desc(apiKeys.createdAt));
  return Response.json(rows);
}
export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const { projectId } = await context.params;
  const access = await memberProject(request, projectId);
  if ("failure" in access) return access.failure;
  if (!apiAccessForPlan(access.project.planCode)) {
    return error(
      "api_access_closed",
      "API access isn't open yet. Join the waitlist.",
      403,
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error("bad_request", "Invalid JSON", 400);
  }
  const label =
    typeof (body as { label?: unknown }).label === "string"
      ? (body as { label: string }).label
      : "";
  if (label.length < 1 || label.length > 64)
    return error("bad_request", "label must be 1..64 characters", 400);
  const issued = generateToken();
  const salt = randomBytes(16).toString("hex");
  const createdAt = new Date();
  const stamp = formatTimestamp(createdAt);
  const record = {
    key_id: issued.keyId,
    label,
    created_at: stamp,
    revoked_at: null,
    last_used_at: null,
    // Unlimited by default. A trial credit is a product decision that has not
    // been made; issuing keys with an invented limit would be worse than
    // issuing none. Setting a real quota is a follow-up on speechrelay#33.
    quota_audio_seconds: null,
    consumed_audio_seconds: 0,
    expires_at: null,
    scopes: "",
    project_id: projectId,
    salt,
    digest: digest(salt, issued.secret),
  };
  try {
    await getDb().transaction(async (tx) => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, access.user.id))
        .for("update");
      const deleting = await tx
        .select({ userId: accountDeletions.userId })
        .from(accountDeletions)
        .where(eq(accountDeletions.userId, access.user.id))
        .limit(1);
      if (deleting[0]) throw new AccountDeletionInProgress();
      await tx.insert(apiKeys).values({
        keyId: issued.keyId,
        projectId,
        label,
        salt,
        digest: record.digest,
        createdAt,
        createdByUserId: access.user.id,
      });
      // This callback cannot protect against a PostgreSQL COMMIT failure after
      // put() succeeds. That rare failure can leave an authenticating store
      // record without an api_keys row; reconciliation remains manual.
      await (await getKeyStore()).put(record);
    });
  } catch (cause) {
    if (cause instanceof AccountDeletionInProgress) {
      return error("account_deleting", "This account is being deleted.", 409);
    }
    // The failure may be the insert or the put; neither message is logged,
    // because the put's can echo the record and the insert's its values.
    console.error("api_key_issue_failed", classifyFailure(cause));
    return error("projection_failed", "Unable to issue key", 500);
  }
  return Response.json(
    {
      key_id: issued.keyId,
      label,
      created_at: stamp,
      project_id: projectId,
      token: issued.token,
    },
    { status: 201 },
  );
}
