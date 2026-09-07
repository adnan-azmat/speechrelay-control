import type { ReactNode } from "react";
import styles from "./site-chrome.module.css";
import { SITES, type SiteId } from "./sites";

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
          <a className={styles.wordmark} href="https://speechrelay.online">
            SpeechRelay
          </a>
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
