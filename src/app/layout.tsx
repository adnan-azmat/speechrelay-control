import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteFooter, SiteHeader } from "@/design/site-chrome";
import "@/design/tokens.css";
import "@/design/base.css";

export const metadata: Metadata = {
  title: "SpeechRelay Control",
  description: "SpeechRelay control plane",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <SiteHeader current="app" />
        <main id="main">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
