import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { apiKeys, keyProjections } from "@/db/schema";
import { classifyFailure, type ClassifiedFailure } from "@/lib/errors";
import { error } from "@/lib/http";
import { formatTimestamp } from "@/lib/keystore";
import {
  adoptUnprojected,
  completeRevocations,
  requestRevocation,
} from "@/lib/key-projections";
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
  // The revocation is recorded as wanted first, then made in the store, then
  // recorded as done (#217). The store enforces authentication, so the
  // database never says revoked before the store does. A failed store call
  // leaves the key revoke_pending, which a retry here or the daily repair
  // pass completes with the same stamp.
  let failure: ClassifiedFailure | undefined;
  try {
    await adoptUnprojected(getDb(), [keyId]);
    await requestRevocation(getDb(), eq(keyProjections.keyId, keyId), now);
    failure = (await completeRevocations([keyId], now)).lastFailure;
  } catch (cause) {
    failure = classifyFailure(cause);
  }
  const [row] = failure
    ? []
    : await getDb()
        .select({ revokedAt: apiKeys.revokedAt })
        .from(apiKeys)
        .where(eq(apiKeys.keyId, keyId));
  // Without revoked_at the store has not confirmed it; the key stays
  // revoke_pending and the page tells the member it is still active.
  if (!row?.revokedAt) {
    console.error(
      "api_key_revoke_failed",
      failure ?? { class: "revoke_pending" },
    );
    return error("projection_failed", "Unable to revoke key", 500);
  }
  return Response.json({
    key_id: keyId,
    revoked_at: formatTimestamp(row.revokedAt),
  });
}
