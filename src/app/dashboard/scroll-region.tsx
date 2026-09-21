"use client";

import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from "react";

// A horizontally scrollable box around a table. It is a tab stop only while it
// actually overflows, so a table that fits adds no dead stop, and a control
// focused inside it is scrolled back into view — a keyboard reader tabbing
// through a row's actions otherwise moves focus out of sight (#143).
export function overflows(size: {
  scrollWidth: number;
  clientWidth: number;
}): boolean {
  return size.scrollWidth > size.clientWidth;
}

export function bringFocusIntoView(
  container: HTMLElement | null,
  target: EventTarget | null,
) {
  if (!container || target === container) return;
  const element = target as HTMLElement | null;
  if (typeof element?.scrollIntoView !== "function") return;
  // `block: "nearest"` leaves the page where it is; only the box moves, and
  // only as far as it must.
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function ScrollRegionView({
  className,
  label,
  scrollable,
  containerRef,
  onFocus,
  children,
}: {
  className?: string;
  label: string;
  scrollable: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  onFocus: (event: FocusEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  return (
    <div
      ref={containerRef}
      className={className}
      tabIndex={scrollable ? 0 : undefined}
      role={scrollable ? "region" : undefined}
      aria-label={scrollable ? label : undefined}
      onFocus={onFocus}
    >
      {children}
    </div>
  );
}

export function ScrollRegion({
  className,
  label,
  children,
}: {
  className?: string;
  label: string;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setScrollable(overflows(element));
    measure();
    // The box width follows the viewport; its content changes when a row is
    // deleted or a transcript is expanded. Neither moves the box itself, so
    // one observer is not enough. A swapped font changes the table's width
    // without either event.
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const mutations = new MutationObserver(measure);
    mutations.observe(element, { childList: true, subtree: true });
    void document.fonts?.ready.then(measure);
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, []);

  return (
    <ScrollRegionView
      className={className}
      label={label}
      scrollable={scrollable}
      containerRef={containerRef}
      onFocus={(event) =>
        bringFocusIntoView(containerRef.current, event.target)
      }
    >
      {children}
    </ScrollRegionView>
  );
}
