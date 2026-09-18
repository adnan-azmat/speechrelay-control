import { describeError } from "@/lib/errors";
import { error } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/db/client";
import { getPlaygroundConfig, playgroundCorsHeaders } from "@/lib/playground";
import {
  ledgerTotals,
  remainingSeconds,
  resolvePlaygroundAccount,
} from "@/lib/playground-ledger";

export const runtime = "nodejs";

// Tells the playground whether its visitor is signed in, so it can say so
// before asking for the microphone (#129, #170). It only reads: it issues no
// token, spends no grant, records no attempt, and never returns the email. It
// also reports what is left of the free allowance (#197), read without the lock
// that serialises issuance.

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

function corsHeaders(origin: string) {
  const headers = playgroundCorsHeaders(origin);
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  return headers;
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
    headers: corsHeaders(access.config.origin),
  });
}

export async function GET(request: Request) {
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
  const headers = corsHeaders(access.config.origin);
  // The answer depends on the caller's cookie, so no cache may reuse it.
  headers.set("Cache-Control", "no-store");
  const user = await getSessionUser(request);
  if (!user) return Response.json({ signed_in: false }, { headers });
  const account = await resolvePlaygroundAccount(getDb(), user.id);
  return Response.json(
    {
      signed_in: true,
      name: user.name,
      provider: account?.provider ?? null,
      remaining_seconds: account ? await remainingForAccount(account) : null,
    },
    { headers },
  );
}

/**
 * What is left of this visitor's free allowance (#197), so the playground can
 * say so before they decide to start rather than only when it runs out.
 *
 * It uses `ledgerTotals`, not `reconcileLedger`: the reconciling version takes
 * the row lock that serialises issuance, and every playground page load would
 * then contend for it. Both compute the same arithmetic from the same source,
 * so the figure shown here is the figure issuance enforces.
 *
 * `null` means "no figure to show" — an unlimited account, or a ledger read
 * that failed. It never means zero: refusing a session is the token route's
 * job, and a display that guessed would either bar a session wrongly or
 * promise one that will be refused.
 */
async function remainingForAccount(
  account: Awaited<ReturnType<typeof resolvePlaygroundAccount>> & object,
): Promise<number | null> {
  const config = getPlaygroundConfig();
  if (!config) return null;
  if (
    config.unlimitedAccounts.has(
      `${account.provider.toLowerCase()}:${account.providerAccountId}`,
    )
  ) {
    return null;
  }
  try {
    const totals = await ledgerTotals(getDb(), account, new Date());
    return remainingSeconds(config.lifetimeAudioSeconds, totals.charged);
  } catch (error) {
    // Showing no figure is the right answer for the reader, but swallowing the
    // reason is how a key-store outage stays invisible (#198). The page still
    // says nothing; the deployment says why.
    console.error("playground_allowance_unreadable", describeError(error));
    return null;
  }
}
