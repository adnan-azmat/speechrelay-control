import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  allowanceSentence,
  PlaygroundSummary,
  RecordingsSummary,
} from "@/app/dashboard/overview";
import type { PlaygroundAllowance } from "@/lib/playground-allowance";

// #316: the overview leads with the free product. Its allowance line is the
// issuance arithmetic's answer, its one primary action is the playground, and
// what it says about history comes from the known setting.
const PLAY = "https://play.speechrelay.online";
const remaining = (seconds: number): PlaygroundAllowance => ({
  status: "remaining",
  remainingSeconds: seconds,
  lifetimeSeconds: 3600,
});
const playground = (
  allowance: PlaygroundAllowance,
  origin: string | null = PLAY,
) =>
  renderToStaticMarkup(
    <PlaygroundSummary allowance={allowance} playgroundOrigin={origin} />,
  );
const primaryCount = (html: string) =>
  html.match(/class="[^"]*primaryAction[^"]*"/g)?.length ?? 0;

describe("dashboard overview", () => {
  it("says what is left, and never turns an unreadable allowance into zero", () => {
    expect(allowanceSentence(remaining(2710))).toBe(
      "You have 45 minutes 10 seconds of free playground time left, of 60 minutes.",
    );
    expect(allowanceSentence(remaining(0))).toContain("used all");
    const unknown = allowanceSentence({ status: "unknown" });
    expect(unknown).toContain("could not be read");
    expect(unknown).not.toMatch(/\d/);
    expect(allowanceSentence({ status: "unlimited" })).toContain("not limited");
  });

  it("offers the playground as the one primary action only where a session could start", () => {
    for (const allowance of [
      remaining(600),
      { status: "unlimited" },
      // The playground reads the allowance again before Start.
      { status: "unknown" },
    ] as PlaygroundAllowance[]) {
      const html = playground(allowance);
      expect(primaryCount(html)).toBe(1);
      expect(html).toContain(`href="${PLAY}"`);
    }
    // Once API access is open, key issuance owns the primary action.
    const secondary = renderToStaticMarkup(
      <PlaygroundSummary
        allowance={remaining(600)}
        playgroundOrigin={PLAY}
        primary={false}
      />,
    );
    expect(secondary).toContain(`href="${PLAY}"`);
    expect(primaryCount(secondary)).toBe(0);
    for (const html of [
      playground(remaining(0)),
      playground({ status: "unlinked" }),
      playground({ status: "unavailable" }),
      playground(remaining(600), null),
    ])
      expect(primaryCount(html)).toBe(0);
  });

  it("describes recordings from the known setting and links to it, never a second form", () => {
    const render = (storageLive: boolean, retention: 0 | 2592000 | null) =>
      renderToStaticMarkup(
        <RecordingsSummary
          storageLive={storageLive}
          retentionSeconds={retention}
        />,
      );
    expect(render(true, 2592000)).toContain("kept for 30 days");
    expect(render(true, 2592000)).toContain('href="/dashboard/sessions"');
    expect(render(true, 0)).toContain("recordings are Off");
    expect(render(true, null)).toContain("could not be read");
    const off = render(false, 2592000);
    expect(off).toContain("not kept today");
    expect(off).not.toContain('href="/dashboard/sessions"');
    for (const html of [render(true, 2592000), off]) {
      expect(html).toContain('href="/dashboard/settings"');
      expect(html).not.toContain("<form");
      expect(html).toContain(">Change how long recordings are kept</a>");
    }
    // #329: the free product says "recordings", never history or retention.
    for (const html of [render(true, 0), render(true, null), off])
      expect(html).not.toMatch(/histor|retention/i);
  });
});
