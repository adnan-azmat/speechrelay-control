import type { ReactNode } from "react";
import styles from "./site-chrome.module.css";
import { SiteMenu } from "./site-menu";
import { SiteNav } from "./site-nav";
import { siteHref, type SiteId } from "./sites";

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
  links = [],
  dashboardHref,
  signOutHref,
  signOutAction,
}: {
  name: string | null;
  /** The account's own destinations, before Dashboard. The playground passes
      its saved recordings, so they are one step away from any page (#303). */
  links?: readonly { href: string; label: string }[];
  dashboardHref: string;
  /** Where "Sign out" goes when it is a link. Ignored if `signOutAction` is given. */
  signOutHref?: string;
  /** A form action that signs out. `speechrelay-control` holds the session
      cookie, so it signs out with a form POST rather than a link a cross-site
      request could trigger; `speechrelay-play` holds no session and links to
      the dashboard's confirmation page instead. The chrome renders both, so
      the button looks like the link beside it (#235). */
  signOutAction?: (formData: FormData) => void | Promise<void>;
}) {
  return (
    <>
      {/* The name is the label for the two actions beside it, not a heading:
          a reader who cannot see the grouping still hears whose account it is. */}
      <span className={styles.accountName}>{name ?? "Your account"}</span>
      {links.map(({ href, label }) => (
        <a key={href} className={styles.accountAction} href={href}>
          {label}
        </a>
      ))}
      <a className={styles.accountAction} href={dashboardHref}>
        Dashboard
      </a>
      {signOutAction ? (
        <form className={styles.accountForm} action={signOutAction}>
          <button
            className={`${styles.accountAction} ${styles.accountButton}`}
            type="submit"
          >
            Sign out
          </button>
        </form>
      ) : (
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
    <header className={styles.header} data-site-chrome="header">
      <a className={styles.skip} href="#main">
        Skip to main content
      </a>
      <div className={styles.headerInner}>
        <div className={styles.primary}>
          <SiteLockup />
          <SiteMenu>
            <SiteNav current={current} label="Site" />
            {account ? (
              <nav className={styles.account} aria-label="Account">
                {account}
              </nav>
            ) : null}
          </SiteMenu>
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
   except the browser's back button (#185). It carries the same routes as the
   header, laid out as two rows rather than a stack of loose lines (owner,
   2026-09-24): the lock-up, which links home, and the routes share the first
   row; the legal pages sit under a rule in a quieter second row. Below the
   breakpoint each row wraps on its own, so nothing turns into a column of
   single links. */
export function SiteFooter({
  legalLinks,
  current,
  access = { href: `${siteHref("app")}/signin`, label: "Sign in" },
}: {
  legalLinks?: readonly { href: string; label: string }[];
  current?: SiteId;
  /** The access route after the surfaces (#185): "Sign in" by default, which
      claims nothing about the session; speechrelay-control passes "Dashboard"
      when it knows you are signed in. */
  access?: { href: string; label: string };
}) {
  return (
    <footer className={styles.footer} data-site-chrome="footer">
      <div className={styles.footerInner}>
        <div className={styles.footerMain}>
          <SiteLockup compact />
          {current ? (
            <div className={styles.footerRoutes}>
              <SiteNav current={current} label="Surfaces" />
              <nav aria-label="Access">
                <ul className={styles.navList}>
                  <li>
                    <a href={access.href}>{access.label}</a>
                  </li>
                </ul>
              </nav>
            </div>
          ) : null}
        </div>
        {legalLinks ? (
          <nav className={styles.footerLegal} aria-label="Legal">
            <ul className={styles.legalList}>
              {legalLinks.map((link) => (
                <li key={link.href}>
                  <a href={link.href}>{link.label}</a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
      </div>
    </footer>
  );
}
