import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
export default async function Page() {
  if (await getSessionUserFromCookies()) redirect("/dashboard");
  return (
    <>
      <h1>SpeechRelay Control</h1>
      <p>
        {/* An explicit callback: Auth.js otherwise reuses the callback cookie
            left by an earlier playground sign-in and sends the visitor there. */}
        <Link href="/api/auth/signin?callbackUrl=%2Fdashboard">Sign in</Link>
      </p>
    </>
  );
}
