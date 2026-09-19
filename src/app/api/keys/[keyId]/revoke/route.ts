import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys } from "@/db/schema";
import { formatTimestamp, getKeyStore } from "@/lib/keystore";
import { memberKey } from "@/lib/routes";
import { requestOriginFailure } from "@/lib/request-origin";
export const runtime = "nodejs";
export async function POST(
  request: Request,
  context: { params: Promise<{ keyId: string }> },
) {
  const originFailure = requestOriginFailure(request);
  if (originFailure) return originFailure;
  const { keyId } = await context.params;
  const access = await memberKey(request, keyId);
  if ("failure" in access) return access.failure;
  const now = new Date();
  const stamp = formatTimestamp(now);
  // The key store enforces authentication, so revoke it before updating the
  // database record. If the database write fails, access is already stopped;
  // reversing this order could leave a live key recorded as revoked.
  await (await getKeyStore()).revoke(keyId, stamp);
  const [updated] = await getDb()
    .update(apiKeys)
    .set({ revokedAt: now })
    .where(and(eq(apiKeys.keyId, keyId), isNull(apiKeys.revokedAt)))
    .returning({ revokedAt: apiKeys.revokedAt });
  const revokedAt =
    updated?.revokedAt ??
    (
      await getDb()
        .select({ revokedAt: apiKeys.revokedAt })
        .from(apiKeys)
        .where(eq(apiKeys.keyId, keyId))
    )[0]?.revokedAt;
  return Response.json({
    key_id: keyId,
    revoked_at: formatTimestamp(revokedAt ?? now),
  });
}
