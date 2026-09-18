import type { Metadata } from "next";
import type { ReactNode } from "react";
import {
  AccountSignIn,
  AccountSignedIn,
  SiteFooter,
  SiteHeader,
} from "@/design/site-chrome";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { SITE_TITLE } from "@/lib/page-title";
import { signOutToSignIn } from "./signout/actions";
import "@/design/tokens.css";
import "@/design/base.css";
import styles from "./layout.module.css";

export const metadata: Metadata = {
  title: SITE_TITLE,
  description: "SpeechRelay control plane",
  // Set on the root layout so every route, including ones added later, is
  // kept out of search results (#131); robots.ts is the second mechanism.
  robots: { index: false, follow: false },
};

// The dashboard is an app surface, so it takes the identity's ink mode; the
// marketing site and the docs stay on paper. Both modes define the same tokens,
// and ink also sets color-scheme, so the page stays dark whatever the system is.
// Async because the header carries the account on every route (#185). Every
// page route here is already dynamic, so reading the session costs nothing it
// was not already paying.
export default async function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const user = await getSessionUserFromCookies();
  return (
    <html lang="en" data-mode="ink">
      <body>
        <SiteHeader
          current="app"
          account={
            user ? (
              <AccountSignedIn
                name={user.name}
                dashboardHref="/dashboard"
                // This origin holds the session cookie, so signing out is a
                // POST a cross-site request cannot trigger, not a link.
                signOut={
                  <form action={signOutToSignIn}>
                    <button type="submit">Sign out</button>
                  </form>
                }
              />
            ) : (
              <AccountSignIn href="/signin" />
            )
          }
        />
        <main id="main" className={styles.main}>
          {children}
        </main>
        <SiteFooter current="app" />
      </body>
    </html>
  );
}
