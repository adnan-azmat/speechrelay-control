import type {
  MouseEvent,
  MouseEventHandler,
  ReactElement,
  ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryPanel } from "@/app/dashboard/history-panel";
import { DeleteSession } from "@/app/dashboard/delete-session";
import { DownloadLink } from "@/app/dashboard/download-link";
import {
  HISTORY_DEADLINE_MS,
  type HistoryResult,
} from "@/app/dashboard/requests";

// There is no DOM test library here (docs/TRAPS.md), so React's hooks are
// replaced with a minimal store that keeps state between explicit renders.
// This drives the panel's real handlers; focus and layout are browser checks.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  effects: [] as (() => void)[],
  cleanups: [] as (() => void)[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots))
      hooks.slots[index] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.slots[index],
      (value: unknown) => {
        hooks.slots[index] =
          typeof value === "function" ? value(hooks.slots[index]) : value;
      },
    ];
  },
  useCallback: (callback: unknown, dependencies: unknown[]) => {
    const index = hooks.index++;
    const previous = hooks.slots[index] as
      | { dependencies: unknown[]; callback: unknown }
      | undefined;
    if (
      !previous ||
      dependencies.some((value, i) => value !== previous.dependencies[i])
    )
      hooks.slots[index] = { dependencies, callback };
    return (hooks.slots[index] as { callback: unknown }).callback;
  },
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    return (hooks.slots[index] ??= { current: initial });
  },
  useEffect: (effect: () => void | (() => void), dependencies: unknown[]) => {
    const index = hooks.index++;
    const previous = hooks.slots[index] as unknown[] | undefined;
    if (!previous || dependencies.some((value, i) => value !== previous[i])) {
      hooks.slots[index] = dependencies;
      hooks.effects.push(() => {
        const cleanup = effect();
        if (cleanup) hooks.cleanups.push(cleanup);
      });
    }
  },
}));

type Props = {
  children?: ReactNode;
  href?: string;
  onClick?: () => Promise<void> | void;
  onDeleted?: Parameters<typeof DeleteSession>[0]["onDeleted"];
  sessionId?: string;
  ref?: { current: unknown };
  role?: string;
};
type Element = ReactElement<Props>;
const nodes = (node: ReactNode): Element[] =>
  Array.isArray(node)
    ? node.flatMap(nodes)
    : node && typeof node === "object" && "props" in node
      ? [node as Element, ...nodes((node as Element).props.children)]
      : [];
const words = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(words).join(" ")
    : node && typeof node === "object" && "props" in node
      ? words((node as Element).props.children)
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";

function mount(initialHistory?: HistoryResult) {
  hooks.slots = [];
  hooks.cleanups = [];
  let tree!: ReactElement;
  const render = () => {
    hooks.index = 0;
    tree = HistoryPanel({ storageLive: true, initialHistory });
    for (const node of nodes(tree))
      if (node.props.ref) node.props.ref.current = { focus() {} };
    hooks.effects.splice(0).forEach((effect) => effect());
  };
  render();
  return {
    text: () => words(tree),
    region: (role: "status" | "alert") =>
      nodes(tree)
        .filter((node) => node.props.role === role)
        .map(words)
        .join(" ")
        .trim(),
    rows: () =>
      nodes(tree)
        .filter((node) => node.type === DeleteSession)
        .map((node) => node.props.sessionId),
    button: (label: string) =>
      nodes(tree).find(
        (node) => node.type === "button" && words(node).trim() === label,
      ),
    deleted: (sessionId: string, outcome: "deleted" | "gone" = "deleted") =>
      nodes(tree).find(
        (node) =>
          node.type === DeleteSession && node.props.sessionId === sessionId,
      )!.props.onDeleted!(outcome),
    async settle() {
      for (let i = 0; i < 40; i++) await Promise.resolve();
      render();
    },
  };
}

const session = (id: string) => ({
  session_id: id,
  started_at: "2026-10-04T00:00:00Z",
  audio_seconds: 12,
  retention_seconds: 2592000,
  has_transcript: true,
  has_audio: true,
});
const page = (ids: string[], nextCursor: string | null = null) => ({
  ok: true as const,
  sessions: ids.map(session),
  sync: "complete" as const,
  syncProgress: { status: "complete" as const, inserted: 0 },
  nextCursor,
});
const body = (ids: string[], nextCursor: string | null = null) =>
  Response.json({
    sessions: ids.map(session),
    sync: "complete",
    sync_progress: { status: "complete", inserted: 0 },
    next_cursor: nextCursor,
  });

afterEach(() => {
  hooks.cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("history recovery (#291)", () => {
  it("ends a stalled first load with a failure and a way to check again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const view = mount();
    expect(view.text()).toContain("Loading session history…");
    await vi.advanceTimersByTimeAsync(HISTORY_DEADLINE_MS);
    await view.settle();
    expect(view.text()).not.toContain("Loading session history…");
    expect(view.text()).toContain("Unable to load session history.");
    expect(view.button("Check again")).toBeDefined();
  });

  it.each([
    [503, "Could not refresh session history."],
    [401, "Your sign-in has expired."],
  ])(
    "clears the %i alert once a retried older page loads",
    async (status, alert) => {
      const responses = [new Response(null, { status }), body(["b"])];
      const fetchImpl = vi.fn(async () => responses.shift()!);
      vi.stubGlobal("fetch", fetchImpl);
      const view = mount(page(["a"], "cursor-1"));

      await view.button("Load older sessions")!.props.onClick!();
      await view.settle();
      expect(view.text()).toContain(alert);
      expect(view.rows()).toEqual(["a"]);

      await view.button("Load older sessions")!.props.onClick!();
      await view.settle();
      // The same page was asked for again, and the stale alert is gone.
      expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
        "/api/sessions?cursor=cursor-1",
        "/api/sessions?cursor=cursor-1",
      ]);
      expect(view.rows()).toEqual(["a", "b"]);
      expect(view.text()).not.toContain(alert);
    },
  );
});

describe("a failed Check again is said once (#322)", () => {
  const failure =
    "Could not refresh session history. Showing the last loaded list.";
  const count = (text: string, part: string) => text.split(part).length - 1;

  it("states one failure per press in the status, keeps the list, and clears on success", async () => {
    const responses = [
      new Response(null, { status: 503 }),
      new Response(null, { status: 503 }),
      body(["a", "b"]),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => responses.shift()!),
    );
    const view = mount(page(["a"]));

    for (let press = 0; press < 2; press++) {
      await view.button("Check again")!.props.onClick!();
      await view.settle();
      expect(count(view.text(), failure)).toBe(1);
      expect(view.region("status")).toBe(failure);
      expect(view.region("alert")).toBe("");
      expect(view.rows()).toEqual(["a"]);
    }

    await view.button("Check again")!.props.onClick!();
    await view.settle();
    expect(view.text()).toContain("Session history checked.");
    expect(view.text()).not.toContain(failure);
    expect(view.rows()).toEqual(["a", "b"]);
  });

  it("leaves an expired sign-in to the alert and its link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    const view = mount(page(["a"]));
    await view.button("Check again")!.props.onClick!();
    await view.settle();
    expect(view.region("status")).toBe("");
    expect(view.region("alert")).toContain("Your sign-in has expired.");
  });

  it("shows a failed older page after a failed press", async () => {
    const responses = [
      new Response(null, { status: 503 }),
      new Response(null, { status: 503 }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => responses.shift()!),
    );
    const view = mount(page(["a"], "cursor-1"));
    await view.button("Check again")!.props.onClick!();
    await view.settle();
    await view.button("Load older sessions")!.props.onClick!();
    await view.settle();
    // The new failure is announced by the alert, not left in the old status.
    expect(view.region("status")).toBe("");
    expect(view.region("alert")).toBe(failure);
  });
});

describe("confirmed deletions stay out of later reads (#292)", () => {
  it.each(["deleted", "gone"] as const)(
    "keeps a %s row out of a refresh and an older page that answer late",
    async (outcome) => {
      // Each read waits until the test gives it an answer and releases it.
      const answers: Response[] = [];
      const release: Array<() => void> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              const index = release.length;
              release.push(() => resolve(answers[index]!));
            }),
        ),
      );
      const view = mount(page(["a", "b"], "cursor-1"));

      // Both reads leave before the deletion is confirmed.
      const refresh = view.button("Check again")!.props.onClick!();
      const older = view.button("Load older sessions")!.props.onClick!();
      view.deleted("a", outcome);
      await view.settle();
      expect(view.rows()).toEqual(["b"]);

      answers[0] = body(["a", "b"], "cursor-1");
      release[0]!();
      await refresh;
      await view.settle();
      expect(view.rows()).toEqual(["b"]);

      answers[1] = body(["a", "c"]);
      release[1]!();
      await older;
      await view.settle();
      expect(view.rows()).toEqual(["b", "c"]);
      expect(view.text()).toContain("Session history checked.");
    },
  );
});

describe("a failed download stays on the page (#299)", () => {
  it("asks once per press, keeps the page, and offers sign-in back to it", async () => {
    hooks.slots = [];
    let tree!: ReactElement;
    const render = () => {
      hooks.index = 0;
      tree = DownloadLink({
        href: "/api/sessions/s1/download",
        returnTo: "/dashboard/sessions/s1",
        children: "Transcript",
      });
    };
    render();
    const answer = Promise.withResolvers<Response>();
    const fetchMock = vi.fn(() => answer.promise);
    vi.stubGlobal("fetch", fetchMock);
    const preventDefault = vi.fn();
    // The link's real handler takes the click event; only preventDefault is read.
    const press = () =>
      (
        nodes(tree).find((node) => node.type === "a")!.props
          .onClick as unknown as MouseEventHandler
      )({ preventDefault } as unknown as MouseEvent);

    press();
    render();
    press();
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    answer.resolve(Response.json({ error: {} }, { status: 401 }));
    for (let i = 0; i < 40; i++) await Promise.resolve();
    render();
    expect(words(tree)).toContain("Your sign-in has ended");
    expect(
      nodes(tree).find((node) => words(node).trim() === "Sign in again")!.props
        .href,
    ).toBe("/signin?callbackUrl=%2Fdashboard%2Fsessions%2Fs1");
  });
});
