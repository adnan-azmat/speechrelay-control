import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HistoryPanel } from "@/app/dashboard/history-panel";
import { KeysPanel } from "@/app/dashboard/keys-panel";
import { ErasurePanel } from "@/app/dashboard/settings/erasure-panel";
import {
  deleteAccount,
  deleteStoredSession,
  erasePlaygroundHistory,
  HISTORY_DEADLINE_MS,
  loadHistory,
  loadRetention,
  loadErasureStatus,
  saveRetention,
  singleFlight,
  type SyncProgress,
} from "@/app/dashboard/requests";
import { AccountDeletionPanel } from "@/app/dashboard/settings/account-deletion-panel";
import { ApiAccessNotice } from "@/app/dashboard/api-access-notice";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const respond = (status: number, body: unknown = {}) =>
  vi.fn(async () => Response.json(body, { status })) as unknown as typeof fetch;
const offline = () =>
  vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;

describe("dashboard API access gate (#190)", () => {
  it("replaces key issuance with the waitlist while access is closed", () => {
    const html = renderToStaticMarkup(<ApiAccessNotice />);
    expect(html).toContain("API access isn&#x27;t open yet");
    expect(html).toContain('href="https://www.speechrelay.online/waitlist"');
    expect(html).toContain("Join the API waitlist");
    expect(html).not.toContain("Issue key");
  });
});

describe("dashboard requests", () => {
  it("never reports an unchecked store as confirmed empty history", async () => {
    for (const sync of ["failed", "complete", "unconfigured"]) {
      expect(
        await loadHistory(null, respond(200, { sessions: [], sync })),
      ).toEqual({
        ok: true,
        sessions: [],
        sync,
        syncProgress: null,
        nextCursor: null,
      });
    }
    expect(await loadHistory(null, offline())).toEqual({ ok: false });
    expect(await loadHistory(null, respond(500))).toEqual({ ok: false });
    expect(await loadHistory(null, respond(401))).toEqual({
      ok: false,
      authenticationRequired: true,
    });
  });

  it("reads sync_progress exactly and treats anything else as unconfirmed (#215)", async () => {
    const progress = async (value: unknown) => {
      const result = await loadHistory(
        null,
        respond(200, { sessions: [], sync: "failed", sync_progress: value }),
      );
      return result.ok ? result.syncProgress : "not ok";
    };
    const partial = {
      status: "partial",
      inserted: 3,
      reason: "budget",
      retryAfterSeconds: 1,
    };
    expect(await progress(partial)).toEqual(partial);
    expect(await progress({ status: "complete", inserted: 0 })).toEqual({
      status: "complete",
      inserted: 0,
    });
    for (const unreadable of [
      undefined,
      "complete",
      { status: "complete" },
      { status: "complete", inserted: -1 },
      { status: "unconfigured", inserted: 2 },
      { ...partial, reason: "later" },
      { ...partial, retryAfterSeconds: 0 },
      { ...partial, retryAfterSeconds: 3601 },
      { status: "done", inserted: 0 },
    ]) {
      expect(await progress(unreadable)).toBeNull();
    }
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
      expect.anything(),
    );
  });

  it("settles a stalled history read or delete at the deadline (#291)", async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => {});
      const hung = vi.fn(never) as unknown as typeof fetch;
      // Headers arrive, the body never does, and abort is ignored.
      const bodyStall = (async () => ({
        ok: true,
        status: 200,
        json: never,
      })) as unknown as typeof fetch;
      const settled: unknown[] = [];
      for (const pending of [
        loadHistory(null, hung),
        loadHistory("next", bodyStall),
        deleteStoredSession("a", hung),
      ])
        void pending.then((value) => settled.push(value));
      await vi.advanceTimersByTimeAsync(HISTORY_DEADLINE_MS - 1);
      expect(settled).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      // A delete that may have committed is unknown, never failed or done.
      expect(settled).toEqual([{ ok: false }, { ok: false }, "uncertain"]);
      const [, init] = (hung as unknown as ReturnType<typeof vi.fn>).mock
        .calls[0] as [string, { signal?: AbortSignal }];
      expect(init.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends one delete for a double click and never calls a lost response a failure", async () => {
    const fetchImpl = offline();
    const run = singleFlight();
    const clicks = await Promise.all([
      run("delete:a", () => deleteStoredSession("a", fetchImpl)),
      run("delete:a", () => deleteStoredSession("a", fetchImpl)),
    ]);
    // The request may have reached the server, so "still stored" would be
    // a guess (#267).
    expect(clicks).toEqual(["uncertain", undefined]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // The guard is released, so an explicit retry is possible.
    expect(
      await run("delete:a", () => deleteStoredSession("a", fetchImpl)),
    ).toBe("uncertain");
  });

  it("tells a deletion, an already-deleted session, a refusal and an unknown outcome apart", async () => {
    // A 204 has no body, which Response.json cannot build.
    const outcome = (status: number) =>
      deleteStoredSession(
        "a",
        (async () => new Response(null, { status })) as unknown as typeof fetch,
      );
    expect(await outcome(204)).toBe("deleted");
    // A repeated press, or another tab, already removed it.
    expect(await outcome(404)).toBe("gone");
    expect(await outcome(401)).toBe("authentication-required");
    expect(await outcome(403)).toBe("rejected");
    expect(await outcome(503)).toBe("uncertain");
  });

  it("guards issue and revoke actions with separate single-flight keys", async () => {
    const run = singleFlight();
    for (const key of ["issue", "revoke:key-a"]) {
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      const first = run(key, async () => {
        calls += 1;
        await blocked;
      });
      const second = run(key, async () => {
        calls += 1;
      });
      await Promise.resolve();
      expect(calls).toBe(1);
      release();
      await Promise.all([first, second]);
    }
  });

  it("returns validated retention values and distinguishes uncertain outcomes", async () => {
    const setting = {
      surface: "playground",
      retention_seconds: 2592000,
    } as const;
    expect(
      await saveRetention(setting, respond(200, { retention_seconds: 604800 })),
    ).toEqual({ kind: "success", value: 604800 });
    expect(await saveRetention(setting, respond(404))).toEqual({
      kind: "uncertain",
      reason: "invalid-response",
    });
    expect(await saveRetention(setting, offline())).toEqual({
      kind: "uncertain",
      reason: "network",
    });
  });

  it("reports erasure as pending or complete, and a lost response as uncertain", async () => {
    expect(
      await erasePlaygroundHistory(respond(202, { status: "pending" })),
    ).toEqual({ kind: "success", value: "pending" });
    expect(await erasePlaygroundHistory(offline())).toEqual({
      kind: "uncertain",
      reason: "network",
    });
  });

  it("parses account deletion outcomes without treating a refusal as success", async () => {
    const deleted = respond(200, {
      status: "deleted",
      redirect_to: "/signin?deleted=1",
    });
    expect(await deleteAccount("DELETE", deleted)).toEqual({
      kind: "success",
      value: { status: "deleted", redirect_to: "/signin?deleted=1" },
    });
    const blocked = respond(409, {
      error: {
        code: "organization_members",
        message: "Other members still use this organization.",
      },
    });
    expect(await deleteAccount("DELETE", blocked)).toMatchObject({
      kind: "success",
      value: { status: "blocked" },
    });
    expect(await deleteAccount("wrong", respond(400))).toEqual({
      kind: "rejected",
      code: "request_rejected",
      status: 400,
    });
  });
});

describe("bounded settings requests (#206)", () => {
  it("distinguishes authentication, pre-write rejection, server failure and invalid success", async () => {
    for (const request of [
      erasePlaygroundHistory,
      loadErasureStatus,
      loadRetention,
    ]) {
      expect(await request(respond(401))).toEqual({
        kind: "authentication-required",
      });
      expect(
        await request(
          respond(403, {
            error: { code: "untrusted", message: "Do not render" },
          }),
        ),
      ).toEqual({ kind: "rejected", code: "request_rejected", status: 403 });
      expect(await request(respond(500))).toEqual({
        kind: "uncertain",
        reason: "server",
      });
      expect(await request(respond(200, {}))).toEqual({
        kind: "uncertain",
        reason: "invalid-response",
      });
      expect(
        await request(vi.fn(async () => new Response(null, { status: 204 }))),
      ).toEqual({ kind: "uncertain", reason: "invalid-response" });
    }
    expect(
      await deleteAccount("DELETE", respond(409, { error: { code: "other" } })),
    ).toEqual({ kind: "uncertain", reason: "invalid-response" });
    expect(
      await deleteAccount(
        "DELETE",
        respond(200, { status: "deleted", redirect_to: "https://example.com" }),
      ),
    ).toEqual({ kind: "uncertain", reason: "invalid-response" });
    expect(
      await loadRetention(
        respond(200, {
          playground_retention_seconds: 0,
          projects: [{ project_id: "a", retention_seconds: 123 }],
        }),
      ),
    ).toEqual({ kind: "uncertain", reason: "invalid-response" });
  });

  it("bounds both fetch and stalled body reading, then releases timers", async () => {
    vi.useFakeTimers();
    try {
      for (const bodyStalls of [false, true]) {
        let signal: AbortSignal | undefined;
        const fetchImpl = vi.fn(async (_url, init) => {
          signal = init?.signal;
          if (!bodyStalls) return await new Promise<Response>(() => {});
          return {
            ok: true,
            status: 200,
            json: () => new Promise(() => {}),
          } as Response;
        }) as typeof fetch;
        const result = erasePlaygroundHistory(fetchImpl);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await result).toEqual({ kind: "uncertain", reason: "timeout" });
        expect(signal?.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts in-flight work on unmount and does not start work for an aborted owner", async () => {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn(async (_url, init) => {
      signal = init?.signal;
      return await new Promise<Response>(() => {});
    }) as typeof fetch;
    const result = loadRetention(fetchImpl, controller.signal);
    controller.abort();
    expect(await result).toEqual({ kind: "uncertain", reason: "network" });
    expect(signal?.aborted).toBe(true);
    await loadRetention(fetchImpl, controller.signal);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("history panel", () => {
  it("starts in an announced loading state rather than an empty history", () => {
    const html = renderToStaticMarkup(<HistoryPanel />);
    expect(html).toContain("Loading session history");
    expect(html).not.toContain("No recordings saved yet");
    expect(html).toContain('href="/dashboard/settings"');
  });

  it("distinguishes storage that is not live from a confirmed empty store", () => {
    const notLive = renderToStaticMarkup(<HistoryPanel />);
    expect(notLive).toContain(
      "Session history isn&#x27;t available yet. Playground sessions are not saved today.",
    );

    const live = renderToStaticMarkup(<HistoryPanel storageLive />);
    expect(live).not.toContain("Playground sessions are not saved today");
  });

  const row = {
    session_id: "session-a",
    mode: "mt_asr",
    started_at: "2026-09-19T00:00:00.000Z",
    audio_seconds: 12,
    retention_seconds: 2592000 as const,
  };
  const render = (
    sessions: (typeof row)[],
    sync: "complete" | "unconfigured" | "failed",
    syncProgress: SyncProgress | null,
  ) =>
    renderToStaticMarkup(
      <HistoryPanel
        storageLive
        initialHistory={{
          ok: true,
          sessions,
          sync,
          syncProgress,
          nextCursor: null,
        }}
      />,
    );

  it("renders the server-provided first page without a hydration load", () => {
    const html = render([row], "complete", { status: "complete", inserted: 0 });
    expect(html).toContain("12 seconds");
    expect(html).not.toContain("Loading session history");
    expect(html).not.toContain("No recordings saved yet");
  });

  it("renders the start time zone-free on the server so hydration matches", () => {
    // The first page is server-rendered; a label formatted in the server's
    // zone differed from the reader's and threw React error #418 in production.
    const html = render([row], "complete", { status: "complete", inserted: 0 });
    expect(html).toMatch(
      /<time id="[^"]+" dateTime="2026-09-19T00:00:00.000Z">2026-09-19T00:00:00.000Z<\/time>/,
    );
  });

  // #312: the server's effective deadline, as a local time; an older
  // response without one keeps the period rather than a guessed date.
  it("shows when a recording stops being available, from the server's date", () => {
    const dated = render(
      [{ ...row, expires_at: "2026-09-26T00:00:00.000Z" } as typeof row],
      "complete",
      { status: "complete", inserted: 0 },
    );
    expect(dated).toContain("Available until");
    expect(dated).toContain('dateTime="2026-09-26T00:00:00.000Z"');
    const undated = render([row], "complete", {
      status: "complete",
      inserted: 0,
    });
    expect(undated).not.toContain("Available until");
    expect(undated).toContain("Kept for");
  });

  it("rounds a stored audio length for reading", () => {
    // Production stores the worker's exact figure, e.g. 28.211375 seconds.
    const html = render([{ ...row, audio_seconds: 28.211375 }], "complete", {
      status: "complete",
      inserted: 0,
    });
    expect(html).toContain("28 seconds");
    expect(html).not.toContain("28.211375");
  });

  it("lists each session as one row whose actions name their session (#224, #267)", () => {
    const html = render([row], "complete", { status: "complete", inserted: 0 });
    // A table squeezed the actions into a ~390px-tall row at 375px.
    expect(html).not.toContain("<table");
    for (const action of [
      "Open transcript",
      "Download transcript",
      "Download audio",
      "Delete recording",
    ])
      expect(html).toContain(action);
    // The transcript is read on the session's page, not as raw lines here.
    expect(html).not.toContain("Show transcript");
    const started = html.match(/<time id="([^"]+)"/)?.[1];
    expect(started).toBeTruthy();
    expect(html.split(`aria-describedby="${started}"`)).toHaveLength(5);
    // The first press only asks; nothing deletes until it is confirmed.
    expect(html).not.toContain("Delete permanently");
  });

  it("confirms an empty history only from a complete check (#215)", () => {
    const empty = render([], "complete", { status: "complete", inserted: 0 });
    expect(empty).toContain("No recordings saved yet.");
    // #311: a confirmed empty list invites a first recording, and says when
    // one would not appear rather than claiming history is on.
    expect(empty).toContain('href="https://play.speechrelay.online"');
    expect(empty).toContain("unless playground history is set to Off");
    // A producer that sends only the legacy field stops at a cap and still
    // says "complete", so it cannot confirm emptiness.
    const legacy = render([], "complete", null);
    expect(legacy).not.toContain("No recordings saved yet");
    expect(legacy).not.toContain("Open the playground");
    expect(legacy).toContain(
      "Session history is still being checked. Check again to look for more sessions.",
    );
  });

  it("explains a partial check above the rows it keeps (#215)", () => {
    const partial = (reason: "budget" | "busy" | "retry") =>
      ({
        status: "partial",
        inserted: 1,
        reason,
        retryAfterSeconds: 60,
      }) as const;
    const withRows = render([row], "failed", partial("busy"));
    expect(withRows).toContain(
      "Showing sessions found so far. Check again to look for more.",
    );
    expect(withRows.indexOf("found so far")).toBeLessThan(
      withRows.indexOf("Check again</button>"),
    );
    expect(withRows.indexOf("Check again</button>")).toBeLessThan(
      withRows.indexOf("12 seconds"),
    );
    expect(render([], "failed", partial("retry"))).toContain(
      "Some sessions could not be checked. Try again later.",
    );
    const failed = render([row], "failed", { status: "failed", inserted: 1 });
    expect(failed).toContain("Stored sessions could not be checked just now");
    expect(failed).toContain("12 seconds");
    expect(failed).toContain("Check again</button>");
  });

  it("offers no check while storage is not live", () => {
    const html = renderToStaticMarkup(
      <HistoryPanel
        initialHistory={{
          ok: true,
          sessions: [],
          sync: "unconfigured",
          syncProgress: { status: "unconfigured", inserted: 0 },
          nextCursor: null,
        }}
      />,
    );
    expect(html).toContain("Playground sessions are not saved today");
    expect(html).not.toContain("Check again");
    expect(html).not.toContain("No recordings saved yet");
  });
});

describe("key actions (#157)", () => {
  it("keeps the key actions labelled and exposes the accessible interaction copy", () => {
    const html = renderToStaticMarkup(
      <KeysPanel
        projectId="project-a"
        apiAccess
        keys={[
          {
            key_id: "key-a",
            project_id: "project-a",
            label: "Production",
            created_at: new Date("2026-08-28T10:00:00.000Z"),
            last_used_at: null,
            revoked_at: null,
          },
        ]}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Revoke Production");
    expect(html).not.toContain("Confirm revoke");

    const source = readFileSync(
      join(process.cwd(), "src/app/dashboard/keys-panel.tsx"),
      "utf8",
    );
    expect(source).toContain("Confirm revoke ${key.label}");
    expect(source).toContain("Revoke cancelled.");
    expect(source).toContain('event.key !== "Escape"');
    expect(source).toContain("Copy is unavailable. Select the token above.");
  });

  it("puts the usage table before the organization scope switcher", () => {
    const source = readFileSync(
      join(process.cwd(), "src/app/dashboard/usage/page.tsx"),
      "utf8",
    );
    expect(source.indexOf("<UsageTable")).toBeLessThan(source.indexOf("<nav"));
  });
});

describe("key inventory (#173)", () => {
  const keys = [
    {
      key_id: "key-a",
      project_id: "project-a",
      label: "Production",
      created_at: new Date("2026-08-28T10:00:00.000Z"),
      last_used_at: null,
      revoked_at: null,
    },
    {
      key_id: "key-b",
      project_id: "project-a",
      label: "Old key",
      created_at: new Date("2026-08-27T10:00:00.000Z"),
      last_used_at: new Date("2026-08-27T11:00:00.000Z"),
      revoked_at: new Date("2026-08-28T11:00:00.000Z"),
    },
  ];

  /** The markup of the one row whose text contains `label`. */
  function row(html: string, label: string) {
    return (
      html.match(
        new RegExp(`<li[^>]*>(?:(?!</li>).)*${label}(?:(?!</li>).)*</li>`, "s"),
      )?.[0] ?? ""
    );
  }

  it("lists active and revoked keys in one inventory with each action in its own row", () => {
    const html = renderToStaticMarkup(
      <KeysPanel projectId="project-a" apiAccess keys={keys} />,
    );

    expect(html).toMatch(
      /<ul[^>]*>(?:(?!<\/ul>).)*Production(?:(?!<\/ul>).)*Old key(?:(?!<\/ul>).)*<\/ul>/s,
    );

    const active = row(html, "Production");
    expect(active).toContain("key-a");
    expect(active).toContain("Key ID");
    expect(active).toContain("Created");
    expect(active).toContain("Last used");
    expect(active).toContain("Never");
    expect(active).toContain("Active");
    expect(active).toContain("Revoke Production");

    const revoked = row(html, "Old key");
    expect(revoked).toContain("key-b");
    expect(revoked).toContain("Revoked");
    expect(revoked).not.toContain("Revoke Old key");
  });

  it("offers no action at all for a revoked key", () => {
    const html = renderToStaticMarkup(
      <KeysPanel projectId="project-a" apiAccess={false} keys={[keys[1]!]} />,
    );
    expect(html).toContain("Revoked");
    expect(html).not.toContain("<button");
  });

  it("lets a long label break instead of widening the page at 375px", () => {
    // A label may be one unbroken word up to 64 characters, and the action
    // repeats it, so the row must allow breaks; without this the page scrolled
    // horizontally in a 375px probe.
    const css = readFileSync(
      join(process.cwd(), "src/app/dashboard/dashboard.module.css"),
      "utf8",
    );
    const row = css.match(/\.keyRow[^{]*\{[^}]*\}/s)?.[0] ?? "";
    expect(row).toContain("overflow-wrap: anywhere");
    // #298: a long word or URL in a stored transcript scrolled the
    // conversation sideways (915px inside 341px at 375px) until turn text
    // could break anywhere; the rendered measurement is in the issue.
    const turn = css.match(/\n\.turn p \{[^}]*\}/)?.[0] ?? "";
    expect(turn).toContain("overflow-wrap: anywhere");
  });
});

describe("playground history erasure (#171)", () => {
  it("says what is erased and what is kept before anything is pressed", () => {
    const html = renderToStaticMarkup(<ErasurePanel storageLive={true} />);
    expect(html).toContain("transcripts and audio");
    expect(html).toContain("API keys belong to your organization");
    expect(html).not.toContain("Yes, erase playground history");
  });
});

describe("account deletion (#183)", () => {
  it("explains the deletion boundary and requires a deliberate confirmation", () => {
    const html = renderToStaticMarkup(<AccountDeletionPanel />);
    expect(html).toContain("sessions, transcripts, audio and keys");
    expect(html).toContain("pseudonymous usage record");
    expect(html).toContain("other members");
    // One sentence, so "type" is lower case mid-sentence (#326).
    expect(html).toContain(
      "Choose Delete account, then type DELETE to confirm.",
    );
    expect(html).not.toContain('name="confirmation"');
  });
});
