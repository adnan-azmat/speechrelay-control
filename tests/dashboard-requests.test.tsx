import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HistoryPanel } from "@/app/dashboard/history-panel";
import { ErasurePanel } from "@/app/dashboard/settings/erasure-panel";
import {
  deleteStoredSession,
  erasePlaygroundHistory,
  loadHistory,
  saveRetention,
  singleFlight,
} from "@/app/dashboard/requests";

const respond = (status: number, body: unknown = {}) =>
  vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch;
const offline = () =>
  vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;

describe("dashboard requests", () => {
  it("never reports an unchecked store as confirmed empty history", async () => {
    expect(
      await loadHistory(null, respond(200, { sessions: [], sync: "failed" })),
    ).toEqual({
      ok: true,
      sessions: [],
      complete: false,
      nextCursor: null,
    });
    expect(
      await loadHistory(null, respond(200, { sessions: [], sync: "complete" })),
    ).toEqual({
      ok: true,
      sessions: [],
      complete: true,
      nextCursor: null,
    });
    expect(await loadHistory(null, offline())).toEqual({ ok: false });
    expect(await loadHistory(null, respond(500))).toEqual({ ok: false });
  });

  it("carries the opaque cursor forward instead of restarting the list", async () => {
    const fetchImpl = respond(200, {
      sessions: [],
      sync: "complete",
      next_cursor: "next-page",
    });
    expect(await loadHistory("first-page", fetchImpl)).toMatchObject({
      ok: true,
      nextCursor: "next-page",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/sessions?cursor=first-page",
      undefined,
    );
  });

  it("sends one delete for a double click and reports a rejected fetch as a failure", async () => {
    const fetchImpl = offline();
    const run = singleFlight();
    const clicks = await Promise.all([
      run("delete:a", () => deleteStoredSession("a", fetchImpl)),
      run("delete:a", () => deleteStoredSession("a", fetchImpl)),
    ]);
    expect(clicks).toEqual([false, undefined]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // The guard is released, so an explicit retry is possible.
    expect(
      await run("delete:a", () => deleteStoredSession("a", fetchImpl)),
    ).toBe(false);
  });

  it("returns the persisted retention value, or null when the save fails", async () => {
    const setting = {
      surface: "playground",
      retention_seconds: 2592000,
    } as const;
    expect(
      await saveRetention(setting, respond(200, { retention_seconds: 604800 })),
    ).toBe(604800);
    expect(await saveRetention(setting, respond(404))).toBeNull();
    expect(await saveRetention(setting, offline())).toBeNull();
  });

  it("reports erasure as pending or complete, and a failure as null", async () => {
    expect(
      await erasePlaygroundHistory(respond(202, { status: "pending" })),
    ).toBe("pending");
    expect(await erasePlaygroundHistory(offline())).toBeNull();
  });
});

describe("history panel", () => {
  it("starts in an announced loading state rather than an empty history", () => {
    const html = renderToStaticMarkup(<HistoryPanel />);
    expect(html).toContain("Loading session history");
    expect(html).not.toContain("No sessions stored yet");
    expect(html).toContain('href="/dashboard/settings"');
  });
});

describe("playground history erasure (#171)", () => {
  it("says what is erased and what is kept before anything is pressed", () => {
    const html = renderToStaticMarkup(<ErasurePanel />);
    expect(html).toContain("transcripts and audio");
    expect(html).toContain("API keys belong to your organization");
    expect(html).not.toContain("Yes, erase playground history");
  });
});
