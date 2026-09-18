import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteFooter, SiteHeader } from "@/design/site-chrome";
import { SITE_TITLE } from "@/lib/page-title";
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
export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" data-mode="ink">
      <body>
        <SiteHeader current="app" />
        <main id="main" className={styles.main}>
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
