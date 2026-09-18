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
      href="https://www.speechrelay.online"
    >
      <SiteMark compact={compact} />
      <span className={styles.wordmark}>SpeechRelay</span>
    </a>
  );
}

/* Account state in the header (#185). The four sites know different things:
   speechrelay-www and speechrelay-docs are static, have no auth and may make no
   network call, so they can offer the route but can never say who you are;
   speechrelay-play learns it from the dashboard's read-only account route; and
   speechrelay-control knows it from the session. So the header takes a slot and
   each site fills it, while these two components keep the shape identical
   everywhere — that is the whole point of putting it in the chrome. */
export function AccountSignIn({ href }: { href: string }) {
  return (
    <a className={styles.accountAction} href={href}>
      Sign in
    </a>
  );
}

export function AccountSignedIn({
  name,
  dashboardHref,
  signOutHref,
  signOut,
}: {
  name: string | null;
  dashboardHref: string;
  /** Where "Sign out" goes when it is a link. Ignored if `signOut` is given. */
  signOutHref?: string;
  /** A caller's own sign-out control. `speechrelay-control` holds the session
      cookie, so it signs out with a form POST rather than a link a cross-site
      request could trigger; `speechrelay-play` holds no session and links to
      the dashboard's confirmation page instead. The shape stays the same
      either way, which is the reason this lives in the chrome at all. */
  signOut?: ReactNode;
}) {
  return (
    <>
      {/* The name is the label for the two actions beside it, not a heading:
          a reader who cannot see the grouping still hears whose account it is. */}
      <span className={styles.accountName}>{name ?? "Your account"}</span>
      <a className={styles.accountAction} href={dashboardHref}>
        Dashboard
      </a>
      {signOut ?? (
        <a className={styles.accountAction} href={signOutHref}>
          Sign out
        </a>
      )}
    </>
  );
}

export function SiteHeader({
  current,
  secondaryNav,
  account,
}: {
  current: SiteId;
  secondaryNav?: ReactNode;
  account?: ReactNode;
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
          {account ? (
            <nav className={styles.account} aria-label="Account">
              {account}
            </nav>
          ) : null}
        </div>
        {secondaryNav ? (
          <div className={styles.secondary}>{secondaryNav}</div>
        ) : null}
      </div>
    </header>
  );
}

/* Every site's footer used to be the word "SpeechRelay" and nothing else, so a
   reader who got to the bottom of the playground or the docs had no way on
   except the browser's back button (#185). It now carries the same surfaces the
   header does, which costs nothing and is the second place people look. */
export function SiteFooter({
  legalLinks,
  current,
}: {
  legalLinks?: readonly { href: string; label: string }[];
  current?: SiteId;
}) {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        {current ? (
          <nav aria-label="Surfaces">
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
        ) : null}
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
