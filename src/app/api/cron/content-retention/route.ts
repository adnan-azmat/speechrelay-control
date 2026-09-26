import { createHash, timingSafeEqual } from "node:crypto";
import { error } from "@/lib/http";
import { runRetentionSweep } from "@/lib/retention-sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Vercel Cron calls this once a day with `Authorization: Bearer $CRON_SECRET`.
// An unset secret refuses every call, so deploying before the variable exists
// is safe. The sweep is at-least-once; a failed run is retried tomorrow.
export async function GET(request: Request) {
  if (!authorized(request)) return error("unauthorized", "Unauthorized", 401);
  try {
    const result = await runRetentionSweep();
    // Nothing else records what a run did, so a deletion by the sweep could
    // not be told apart from one by sync-on-view (#99). Counts only.
    const { progress } = result;
    console.info(
      "retention_sweep.done",
      JSON.stringify({
        configured: result.configured,
        intentsRecorded: result.intentsRecorded,
        ownersScanned: result.ownersScanned,
        ownersPending: result.ownersPending,
        deletionsAttempted: result.deletionsAttempted,
        deletionsFailed: result.deletionsFailed,
        accountDeletionsFinalized: result.accountDeletionsFinalized,
        keysAdopted: result.keyRepair.adopted,
        keysAbandoned: result.keyRepair.abandoned,
        keysRevoked: result.keyRepair.revoked,
        keyRevokesFailed: result.keyRepair.failed,
        errors: result.errors,
        scanStatus: progress.scanStatus,
        ownerTiersVisited: progress.ownerTiersVisited,
        budgetExhausted: progress.budgetExhausted,
      }),
    );
    return Response.json(result);
  } catch (cause) {
    // The error type only: no secret, URL or blob name may reach the log.
    console.error(
      `retention_sweep.failed error=${cause instanceof Error ? cause.name : "unknown"}`,
    );
    return error("internal", "Retention sweep failed", 500);
  }
}

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization");
  if (!header) return false;
  // Hashing both sides gives equal-length inputs, so neither an early length
  // check nor timingSafeEqual's length throw can reveal the secret's length.
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
