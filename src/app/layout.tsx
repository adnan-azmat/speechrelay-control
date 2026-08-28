import type { Metadata } from "next";
import type { ReactNode } from "react";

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
        <header>SpeechRelay Control</header>
        {children}
      </body>
    </html>
  );
}
