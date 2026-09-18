import { siteHref } from "@/design/sites";

/**
 * Where signing out lands (owner, 2026-09-18), superseding the same day's
 * earlier decision that it lands on the sign-in page with a signed-out notice.
 * Putting a sign-in form in front of someone who has just chosen to leave reads
 * as an invitation to sign straight back in; the product's front door does not,
 * and its header offers the way back without asking for anything.
 *
 * Taken from the shared site list so there is one place the marketing origin is
 * written down, which is also what #126 will change when it settles the
 * canonical host.
 */
export const SIGNED_OUT_PAGE = siteHref("www");
