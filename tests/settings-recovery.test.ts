import type { ReactElement, ReactNode } from "react";
import type { RetentionSettings } from "@/lib/dashboard/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RetentionPanel } from "@/app/dashboard/retention-panel";
import { ErasurePanel } from "@/app/dashboard/settings/erasure-panel";
import { AccountDeletionPanel } from "@/app/dashboard/settings/account-deletion-panel";

// Exercise event handlers and rerenders without a DOM dependency. Browser focus
// and layout remain separate release checks; these refs only record focus intent.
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
  onClick?: () => void;
  onChange?: (_event: { target: { value: string } }) => void;
  onSubmit?: (_event: { preventDefault: () => void }) => void;
  disabled?: boolean;
  "aria-disabled"?: boolean;
  value?: unknown;
  href?: string;
  ref?: { current: unknown };
};
type Element = ReactElement<Props>;
function nodes(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...nodes(element.props.children)];
}
function words(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(words).join(" ");
  if (node && typeof node === "object" && "props" in node)
    return words((node as Element).props.children);
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : "";
}
function mount(component: () => ReactElement) {
  hooks.slots = [];
  hooks.cleanups = [];
  let tree: ReactElement;
  const focus = vi.fn();
  function render() {
    hooks.index = 0;
    tree = component();
    for (const node of nodes(tree))
      if (node.props.ref) node.props.ref.current = { focus };
    hooks.effects.splice(0).forEach((effect) => effect());
  }
  render();
  return {
    render,
    focus,
    text: () => words(tree),
    all: (type: string) => nodes(tree).filter((node) => node.type === type),
    button: (label: string) =>
      nodes(tree).find(
        (node) => node.type === "button" && words(node) === label,
      )!,
    async settle() {
      for (let i = 0; i < 40; i++) await Promise.resolve();
      render();
    },
  };
}
const settings = {
  playground_retention_seconds: 2592000 as const,
  projects: [],
};
afterEach(() => {
  hooks.cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
});

describe("settings recovery events (#206)", () => {
  it("reads committed retention after response loss and prevents duplicate writes through reconciliation", async () => {
    let current: RetentionSettings = settings;
    let resolveRead!: (_response: Response) => void;
    const fetchImpl = vi.fn(async (_url, init) => {
      if (init.method === "PUT") {
        current = {
          ...settings,
          playground_retention_seconds: 604800,
        };
        throw new TypeError("Response lost after commit");
      }
      return new Promise<Response>((resolve) => {
        resolveRead = resolve;
      });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const view = mount(() =>
      RetentionPanel({
        storageLive: false,
        projects: [],
        initialSettings: settings,
      }),
    );
    const change = view.all("select")[0]!.props.onChange!;
    change({ target: { value: "0" } });
    change({ target: { value: "0" } });
    await view.settle();
    expect(view.text()).toContain("Checking current settings");
    expect(view.all("select")[0]!.props["aria-disabled"]).toBe(true);
    change({ target: { value: "0" } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    resolveRead(Response.json(current));
    await view.settle();
    expect(view.all("select")[0]!.props.value).toBe(604800);
    expect(view.text()).toContain(
      "Current settings loaded. We could not confirm your earlier change.",
    );
    expect(view.text()).not.toContain("unchanged");
  });

  it("releases failed retention readback to an explicit unconfirmed state and GET-only retry", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchImpl);
    const view = mount(() =>
      RetentionPanel({
        storageLive: false,
        projects: [],
        initialSettings: settings,
      }),
    );
    view.all("select")[0]!.props.onChange!({ target: { value: "0" } });
    await view.settle();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(view.text()).toContain("Displayed settings are unconfirmed");
    expect(view.all("select")[0]!.props.value).toBe(2592000);
    expect(view.all("select")[0]!.props["aria-disabled"]).toBe(false);
    fetchImpl.mockResolvedValue(Response.json(settings));
    view.button("Check current settings").props.onClick!();
    await view.settle();
    expect(fetchImpl.mock.calls[2]![1].method).toBeUndefined();
    expect(view.text()).not.toContain("Displayed settings are unconfirmed");
  });

  it.each(["pending", "complete", "unknown"])(
    "reconciles erasure as %s without another POST",
    async (status) => {
      let committed = false;
      const fetchImpl = vi.fn(async (_url, init) => {
        if (init.method === "POST") {
          committed = true;
          throw new TypeError("lost response");
        }
        expect(committed).toBe(true);
        if (status === "unknown") throw new TypeError("readback unavailable");
        return Response.json({ status });
      });
      vi.stubGlobal("fetch", fetchImpl);
      const view = mount(() => ErasurePanel({ storageLive: false }));
      view.button("Erase playground recordings").props.onClick!();
      view.render();
      const confirm = view.button("Yes, erase playground recordings").props
        .onClick!;
      confirm();
      confirm();
      await view.settle();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(view.text()).not.toContain("Playground recordings erased.");
      expect(view.text()).not.toContain("Nothing was changed");
      expect(view.text()).toContain(
        status === "pending"
          ? "Deletion is pending."
          : status === "complete"
            ? "No erasure is currently pending."
            : "We could not confirm whether this request completed.",
      );
      view.button("Erase playground recordings").props.onClick!();
      view.render();
      expect(view.button("Yes, erase playground recordings")).toBeDefined();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      view.button("Cancel").props.onClick!();
      view.render();
      expect(view.focus).toHaveBeenCalled();
    },
  );

  it("requires a new typed confirmation after uncertain account deletion, and reloads without OAuth", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("lost response"));
    vi.stubGlobal("fetch", fetchImpl);
    const view = mount(AccountDeletionPanel);
    view.button("Delete account").props.onClick!();
    view.render();
    view.all("input")[0]!.props.onChange!({ target: { value: "DELETE" } });
    view.render();
    const submit = view.all("form")[0]!.props.onSubmit!;
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    await view.settle();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(view.text()).toContain(
      "We could not confirm whether this request completed.",
    );
    view.button("Reload to check account").props.onClick!();
    expect(reload).toHaveBeenCalledTimes(1);
    view.button("Delete account").props.onClick!();
    view.render();
    expect(view.all("input")[0]!.props.value).toBe("");
    expect(view.button("Delete account").props.disabled).toBe(true);
  });

  it("releases controls after separate mutation and readback deadlines", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(async () => new Promise<Response>(() => {}));
      vi.stubGlobal("fetch", fetchImpl);
      const view = mount(() => ErasurePanel({ storageLive: false }));
      view.button("Erase playground recordings").props.onClick!();
      view.render();
      view.button("Yes, erase playground recordings").props.onClick!();
      await vi.advanceTimersByTimeAsync(10_000);
      view.render();
      expect(view.button("Checking…").props.disabled).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      view.render();
      expect(view.button("Check current state").props["aria-disabled"]).toBe(
        false,
      );
      expect(view.button("Erase playground recordings").props.disabled).toBe(
        false,
      );
      expect(view.text()).toContain(
        "We could not confirm whether this request completed.",
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the organization-member blocker and never renders server-provided copy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: "organization_members",
              message: "Untrusted server copy",
            },
          },
          { status: 409 },
        ),
      ),
    );
    const view = mount(AccountDeletionPanel);
    view.button("Delete account").props.onClick!();
    view.render();
    view.all("input")[0]!.props.onChange!({ target: { value: "DELETE" } });
    view.render();
    view.all("form")[0]!.props.onSubmit!({ preventDefault() {} });
    await view.settle();
    expect(view.text()).toContain("You own an organization with other members");
    expect(view.text()).not.toContain("Untrusted server copy");
    expect(view.focus).toHaveBeenCalled();
    expect(view.all("form")).toHaveLength(0);
  });

  it("invalidates mutation callbacks and avoids readback after unmount", async () => {
    let reject!: (_cause: Error) => void;
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn(async (_url, init) => {
      signal = init.signal;
      return new Promise<Response>((_resolve, fail) => {
        reject = fail;
      });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const view = mount(() => ErasurePanel({ storageLive: false }));
    view.button("Erase playground recordings").props.onClick!();
    view.render();
    view.button("Yes, erase playground recordings").props.onClick!();
    hooks.cleanups.splice(0).forEach((cleanup) => cleanup());
    const before = [...hooks.slots];
    reject(new TypeError("Response lost"));
    await view.settle();
    expect(signal?.aborted).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(hooks.slots).toEqual(before);
  });

  it("offers the fixed settings sign-in recovery without claiming deletion succeeded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 401 })),
    );
    const view = mount(() => ErasurePanel({ storageLive: false }));
    view.button("Erase playground recordings").props.onClick!();
    view.render();
    view.button("Yes, erase playground recordings").props.onClick!();
    await view.settle();
    expect(view.all("a")[0]!.props.href).toBe(
      "/signin?callbackUrl=%2Fdashboard%2Fsettings",
    );
    expect(view.text()).not.toContain("erased.");
  });
});

describe.each([false, true])(
  "settings availability events (storageLive=%s)",
  (storageLive) => {
    it("keeps failed initial load recoverable with no projects", async () => {
      const fetchImpl = vi.fn().mockRejectedValue(new TypeError("offline"));
      vi.stubGlobal("fetch", fetchImpl);
      const view = mount(() => RetentionPanel({ storageLive, projects: [] }));
      await view.settle();
      expect(view.text()).toContain(
        "Unable to load how long recordings are kept",
      );
      fetchImpl.mockResolvedValue(Response.json(settings));
      view.button("Check current settings").props.onClick!();
      await view.settle();
      expect(view.all("select")).toHaveLength(1);
      expect(view.all("select")[0]!.props.value).toBe(2592000);
    });

    it("saves the API preference without changing its request or losing pending feedback", async () => {
      let finish!: (_response: Response) => void;
      const fetchImpl = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetchImpl);
      const view = mount(() =>
        RetentionPanel({
          storageLive,
          projects: [{ id: "project", name: "Personal, Default" }],
          initialSettings: {
            ...settings,
            projects: [{ project_id: "project", retention_seconds: 0 }],
          },
        }),
      );
      view.all("select")[1]!.props.onChange!({ target: { value: "604800" } });
      view.render();
      expect(view.text()).toContain("Saving…");
      expect(view.all("select")[1]!.props["aria-disabled"]).toBe(true);
      expect(fetchImpl).toHaveBeenCalledWith(
        "/api/settings/retention",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            surface: "api",
            project_id: "project",
            retention_seconds: 604800,
          }),
        }),
      );
      finish(Response.json({ retention_seconds: 604800 }));
      await view.settle();
      expect(view.text()).toContain("Saved.");
      expect(view.all("select")[1]!.props.value).toBe(604800);
      expect(view.all("select")[1]!.props["aria-disabled"]).toBe(false);
    });

    it.each([202, 403])(
      "keeps legacy erasure actionable after response %s",
      async (status) => {
        const fetchImpl = vi.fn(async () =>
          Response.json({ status: "pending" }, { status }),
        );
        vi.stubGlobal("fetch", fetchImpl);
        const view = mount(() => ErasurePanel({ storageLive }));
        view.button("Erase playground recordings").props.onClick!();
        view.render();
        view.button("Yes, erase playground recordings").props.onClick!();
        await view.settle();
        expect(fetchImpl).toHaveBeenCalledWith(
          "/api/account/content-erasure",
          expect.objectContaining({ method: "POST" }),
        );
        expect(view.text()).toContain(
          status === 202
            ? "Stored files are still being deleted"
            : "Erasure was rejected.",
        );
        expect(view.text()).not.toContain("Playground recordings erased.");
        expect(view.button("Erase playground recordings").props.disabled).toBe(
          false,
        );
      },
    );
  },
);
