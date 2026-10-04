import { getDb } from "@/db/client";
import { classifyFailure } from "@/lib/errors";
import { getPlaygroundConfig } from "@/lib/playground";
import {
  ledgerTotals,
  remainingSeconds,
  type resolvePlaygroundAccount,
} from "@/lib/playground-ledger";

type Account = NonNullable<
  Awaited<ReturnType<typeof resolvePlaygroundAccount>>
>;

/**
 * What is left of an account's free playground allowance (#197), for the
 * playground before Start and the dashboard overview (#316). One reading, so
 * both say what issuance enforces.
 *
 * It uses `ledgerTotals`, not `reconcileLedger`: the reconciling version takes
 * the row lock that serialises issuance, and every page load would then
 * contend for it. Both compute the same arithmetic from the same source. It
 * reads only: no grant, token, attempt or ledger write.
 *
 * Only `remaining` carries a figure. `unknown` (a read that failed) never
 * becomes zero: refusing a session is the token route's job, and a display
 * that guessed would either bar a session wrongly or promise one that will be
 * refused.
 */
export type PlaygroundAllowance =
  | { status: "remaining"; remainingSeconds: number; lifetimeSeconds: number }
  | { status: "unlimited" }
  | { status: "unknown" }
  | { status: "unlinked" }
  | { status: "unavailable" };

export async function playgroundAllowance(
  account: Account | null,
  now = new Date(),
): Promise<PlaygroundAllowance> {
  let config: ReturnType<typeof getPlaygroundConfig>;
  try {
    config = getPlaygroundConfig();
  } catch {
    return { status: "unknown" };
  }
  if (!config) return { status: "unavailable" };
  if (!account) return { status: "unlinked" };
  if (
    config.unlimitedAccounts.has(
      `${account.provider.toLowerCase()}:${account.providerAccountId}`,
    )
  ) {
    return { status: "unlimited" };
  }
  try {
    const totals = await ledgerTotals(getDb(), account, now);
    return {
      status: "remaining",
      remainingSeconds: remainingSeconds(
        config.lifetimeAudioSeconds,
        totals.charged,
      ),
      lifetimeSeconds: config.lifetimeAudioSeconds,
    };
  } catch (error) {
    // Showing no figure is the right answer for the reader, but swallowing the
    // reason is how a key-store outage stays invisible (#198). The page still
    // says nothing; the deployment says why.
    console.error("playground_allowance_unreadable", classifyFailure(error));
    return { status: "unknown" };
  }
}
