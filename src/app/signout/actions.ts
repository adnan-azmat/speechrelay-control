"use server";

import { cookies } from "next/headers";
import { SIGNED_OUT_PAGE } from "@/lib/auth/pages";

// Sign-out from the dashboard lands on the sign-in page with a signed-out
// message (owner, 2026-09-18). Auth.js deletes the database session and
// clears the host-only cookie.
export async function signOutToSignIn() {
  const { signOut } = await import("@/lib/auth/auth");
  await signOut({ redirectTo: SIGNED_OUT_PAGE });
}

// The confirmation page reached through /api/auth/signout, which the
// playground links to with its own callbackUrl. Auth.js stored that value in
// its callback cookie after checking it with allowedRedirect, and checks it
// again when it signs out, so it cannot point anywhere else.
export async function signOutToCallback() {
  const store = await cookies();
  const callback =
    store.get("__Secure-authjs.callback-url")?.value ??
    store.get("authjs.callback-url")?.value;
  const { signOut } = await import("@/lib/auth/auth");
  await signOut({ redirectTo: callback || SIGNED_OUT_PAGE });
}
