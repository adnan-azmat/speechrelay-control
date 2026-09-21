import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { contentStorageIsLive } from "@/lib/content-blob";
import { loadSessionDetail } from "@/lib/dashboard/data";
import { pageTitle } from "@/lib/page-title";
import { SessionDetail } from "./session-detail";

export const metadata: Metadata = { title: pageTitle("Session") };

export default async function SessionDetailPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const user = await getSessionUserFromCookies();
  if (!user) redirect("/");
  const { sessionId } = await params;
  // Storage off means no session page can be honest about content, direct URL
  // or not. A foreign session and an unknown one both fall through to 404
  // because ownership is checked inside the loader.
  if (!contentStorageIsLive()) {
    return (
      <>
        <h1>Session</h1>
        <p>
          Session history isn&apos;t available yet. Playground sessions are not
          saved today.
        </p>
        <p>
          <Link href="/dashboard/sessions">Back to session history</Link>
        </p>
      </>
    );
  }
  const session = await loadSessionDetail(user.id, sessionId);
  if (!session) notFound();
  return <SessionDetail session={session} />;
}
