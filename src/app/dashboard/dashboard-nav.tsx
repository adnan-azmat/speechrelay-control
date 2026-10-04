"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./dashboard.module.css";

// Recordings comes straight after the overview: it is what the free
// playground leaves behind, and the reason most people come back (#315).
// Its route keeps its old name, so existing links still work.
export const DASHBOARD_SECTIONS = [
  { href: "/dashboard", label: "Overview" },
  { href: "/dashboard/sessions", label: "Recordings" },
  { href: "/dashboard/usage", label: "Usage" },
  { href: "/dashboard/settings", label: "Settings" },
] as const;

/** `page` on the section itself; `true` on a page inside it, such as one
    recording, so the reader still sees where they are. */
export function sectionCurrent(
  pathname: string,
  href: string,
): "page" | "true" | undefined {
  if (pathname === href) return "page";
  if (href !== "/dashboard" && pathname.startsWith(`${href}/`)) return "true";
  return undefined;
}

export function DashboardNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Dashboard" className={styles.sections}>
      <ul>
        {DASHBOARD_SECTIONS.map(({ href, label }) => (
          <li key={href}>
            <Link href={href} aria-current={sectionCurrent(pathname, href)}>
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
