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
import { abandonKey, activateKey, prepareKey } from "@/lib/key-projections";
import { requestOriginFailure } from "@/lib/request-origin";
export const runtime = "nodejs";

class AccountDeletionInProgress extends Error {}
class KeyNotPublished extends Error {}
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
      await prepareKey(tx, {
        keyId: issued.keyId,
        surface: "api",
        ownerUserId: access.user.id,
        projectId,
      });
    });
  } catch (cause) {
    if (cause instanceof AccountDeletionInProgress) {
      return error("account_deleting", "This account is being deleted.", 409);
    }
    // Neither message is logged: the insert's can carry its values.
    console.error("api_key_issue_failed", classifyFailure(cause));
    return error("projection_failed", "Unable to issue key", 500);
  }
  // Published only after the key's projection committed, and made active only
  // if no deletion started meanwhile (#217). A key that fails from here is
  // revoked, and its api_keys row then shows it revoked.
  try {
    if (!(await (await getKeyStore()).createOnce(record)))
      throw new KeyNotPublished();
    if (!(await activateKey(issued.keyId, access.user.id)))
      throw new KeyNotPublished();
  } catch (cause) {
    console.error(
      "api_key_issue_failed",
      cause instanceof KeyNotPublished
        ? { class: "not_published" }
        : classifyFailure(cause),
    );
    await abandonKey(issued.keyId);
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
