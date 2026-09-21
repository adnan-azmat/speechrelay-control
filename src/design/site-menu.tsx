"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./site-chrome.module.css";

/* Below the breakpoint the header has no room for the destinations and the
   account, so the same links fold into a disclosure (#179). It is a
   disclosure, not a modal: the panel is in the page's flow, tabbing carries on
   into the content after it, and nothing is trapped. The button is a plain
   button, so Enter and Space work without code and `aria-expanded` announces
   the state; Escape is the one key a disclosure does not get from the
   platform, so it closes the panel and puts focus back on the button that
   opened it, wherever the reader has tabbed to in the meantime.

   The panel is always rendered and CSS alone decides whether it sits in the
   header row or folds under the button. That keeps the links in the served
   HTML at every width and means the desktop header holds no state. */
export function SiteMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function close(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className={styles.menuButton}
        aria-expanded={open}
        aria-controls="site-menu"
        onClick={() => setOpen((value) => !value)}
      >
        Menu
      </button>
      <div
        id="site-menu"
        className={styles.menu}
        data-open={open ? "true" : "false"}
      >
        {children}
      </div>
    </>
  );
}
