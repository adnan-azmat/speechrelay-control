import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
export default async function Page() {
  if (await getSessionUserFromCookies()) redirect("/dashboard");
  return (
    <main>
      <h1>SpeechRelay Control</h1>
      <p>
        <Link href="/api/auth/signin">Sign in</Link>
      </p>
    </main>
  );
}
