import type { ReactNode } from "react";
import styles from "./site-chrome.module.css";
import { SITES, type SiteId } from "./sites";

/* The mark: four transcript turns, alternately indented, on a 24-unit grid
   (owner-approved drawing, 2026-09-18). Two turns take the text colour and two
   the accent, so it reads as a conversation rather than as a list; the ragged
   right edge is what keeps it from reading as a menu icon. Changing the drawing
   goes back to the owner.

   `compact` drops to three turns. Below about 16px the 2.9-unit gap between
   four strokes closes up and the mark turns into a smudge; three strokes at a
   wider pitch survive. It is the same drawing the favicons use (#152). */
export function SiteMark({ compact = false }: { compact?: boolean }) {
  const turns = compact
    ? [
        { y: 6.8, from: 3.3, to: 15.5, speaker: false },
        { y: 12, from: 8.5, to: 20.7, speaker: true },
        { y: 17.2, from: 3.3, to: 13, speaker: false },
      ]
    : [
        { y: 3.6, from: 3.3, to: 15.5, speaker: false },
        { y: 9.2, from: 8.5, to: 20.7, speaker: true },
        { y: 14.8, from: 3.3, to: 12.5, speaker: false },
        { y: 20.4, from: 8.5, to: 17.5, speaker: true },
      ];
  return (
    <svg
      className={styles.mark}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      {turns.map((turn) => (
        <line
          key={turn.y}
          className={turn.speaker ? styles.markSpeaker : styles.markTurn}
          x1={turn.from}
          y1={turn.y}
          x2={turn.to}
          y2={turn.y}
        />
      ))}
    </svg>
  );
}

/* The lock-up is the mark and the wordmark together, and it is the only place
   either one is used. Horizontal sits in the site header; stacked is for a
   centred entry point, such as the sign-in page. */
export function SiteLockup({
  orientation = "horizontal",
  compact = false,
}: {
  orientation?: "horizontal" | "stacked";
  compact?: boolean;
}) {
  return (
    <a
      className={
        orientation === "stacked" ? styles.lockupStacked : styles.lockup
      }
      href="https://speechrelay.online"
    >
      <SiteMark compact={compact} />
      <span className={styles.wordmark}>SpeechRelay</span>
    </a>
  );
}

export function SiteHeader({
  current,
  secondaryNav,
}: {
  current: SiteId;
  secondaryNav?: ReactNode;
}) {
  return (
    <header className={styles.header}>
      <a className={styles.skip} href="#main">
        Skip to main content
      </a>
      <div className={styles.headerInner}>
        <div className={styles.primary}>
          <SiteLockup />
          <nav aria-label="Site">
            <ul className={styles.navList}>
              {SITES.filter((site) => site.live).map((site) => (
                <li key={site.id}>
                  <a
                    href={site.href}
                    aria-current={site.id === current ? "page" : undefined}
                  >
                    {site.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        {secondaryNav ? (
          <div className={styles.secondary}>{secondaryNav}</div>
        ) : null}
      </div>
    </header>
  );
}

export function SiteFooter({
  legalLinks,
}: {
  legalLinks?: readonly { href: string; label: string }[];
}) {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        {legalLinks ? (
          <nav aria-label="Legal">
            <ul className={styles.legalList}>
              {legalLinks.map((link) => (
                <li key={link.href}>
                  <a href={link.href}>{link.label}</a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <p>SpeechRelay</p>
      </div>
    </footer>
  );
}
