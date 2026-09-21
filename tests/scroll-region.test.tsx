import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  bringFocusIntoView,
  overflows,
  ScrollRegionView,
} from "@/app/dashboard/scroll-region";

describe("scroll region (#143)", () => {
  function region(scrollable: boolean) {
    return renderToStaticMarkup(
      <ScrollRegionView
        label="Session history"
        scrollable={scrollable}
        containerRef={{ current: null }}
        onFocus={() => {}}
      >
        <table />
      </ScrollRegionView>,
    );
  }

  it("names a focusable box with a region role", () => {
    const html = region(true);
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Session history"');
  });

  it("leaves a box that fits out of the tab order", () => {
    const html = region(false);
    expect(html).not.toContain("tabindex");
    expect(html).not.toContain('role="region"');
    expect(html).not.toContain("aria-label");
  });

  it("treats a box as scrollable only when its content is wider than it", () => {
    expect(overflows({ scrollWidth: 420, clientWidth: 400 })).toBe(true);
    expect(overflows({ scrollWidth: 400, clientWidth: 400 })).toBe(false);
  });

  it("brings a focused child into view without moving the page", () => {
    const calls: Array<{ block: string; inline: string }> = [];
    const target = {
      scrollIntoView: (options: { block: string; inline: string }) =>
        calls.push(options),
    };
    const container = {} as HTMLElement;

    bringFocusIntoView(container, target as unknown as HTMLElement);
    expect(calls).toEqual([{ block: "nearest", inline: "nearest" }]);

    // The box itself and a missing target must not cause a scroll.
    bringFocusIntoView(container, container);
    bringFocusIntoView(container, null);
    bringFocusIntoView(null, target as unknown as HTMLElement);
    expect(calls).toHaveLength(1);
  });
});
