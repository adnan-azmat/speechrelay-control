import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";

// The app has one front door: the sign-in page explains the account (#163).
export default async function Page() {
  if (await getSessionUserFromCookies()) redirect("/dashboard");
  // An explicit callback: Auth.js otherwise reuses the callback cookie left by
  // an earlier playground sign-in and sends the visitor there.
  redirect("/signin?callbackUrl=%2Fdashboard");
}
