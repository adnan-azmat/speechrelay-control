import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import {
  AccountSignIn,
  AccountSignedIn,
  SiteFooter,
  SiteHeader,
} from "@/design/site-chrome";
import { SiteAnalytics } from "@/design/site-analytics";
import { LEGAL_LINKS } from "@/design/sites";
import { IDENTIFIER_ROUTES } from "@/lib/analytics";
import { getSessionUserFromCookies } from "@/lib/auth/session";
import { SITE_TITLE } from "@/lib/page-title";
import { signOutToSignIn } from "./signout/actions";
import "@/design/tokens.css";
import "@/design/base.css";

export const metadata: Metadata = {
  title: SITE_TITLE,
  description: "SpeechRelay control plane",
  // Set on the root layout so every route, including ones added later, is
  // kept out of search results (#131); robots.ts is the second mechanism.
  robots: { index: false, follow: false },
};

// The browser's own chrome and the platform's form and scrollbar colours: ink
// mode, whatever the system setting is. The value is --color-bg for ink in
// src/design/tokens.css, and tests/viewport.test.ts fails if the two drift.
export const viewport: Viewport = {
  themeColor: "#1a1a18",
  colorScheme: "dark",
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
                signOutAction={signOutToSignIn}
              />
            ) : (
              <AccountSignIn href="/signin" />
            )
          }
        />
        <main id="main">{children}</main>
        <SiteFooter
          current="app"
          legalLinks={LEGAL_LINKS}
          // The footer's access route agrees with the header: this origin
          // knows the session, so a signed-in visitor is offered the
          // dashboard, not a sign-in they have already done.
          access={
            user
              ? { href: "/dashboard", label: "Dashboard" }
              : { href: "/signin", label: "Sign in" }
          }
        />
        <SiteAnalytics identifierRoutes={IDENTIFIER_ROUTES} />
      </body>
    </html>
  );
}
