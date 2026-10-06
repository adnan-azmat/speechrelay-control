import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { KeyInventory, type DashboardKey } from "@/app/dashboard/key-inventory";
import { RetentionPanel } from "@/app/dashboard/retention-panel";
import { UsageTable, summarizeQuota } from "@/app/dashboard/usage-table";
import { scopeDescription } from "@/lib/dashboard/presentation";
import type { UsageKey } from "@/lib/dashboard/usage";
import { localDateTime } from "@/lib/dashboard/presentation";

describe("dashboard key inventory", () => {
  it("renders key metadata and never sensitive key material or external assets", () => {
    const keys: (DashboardKey & { salt: string; digest: string })[] = [
      {
        key_id: "active-key-id",
        project_id: "project-id",
        label: "Production",
        created_at: new Date("2026-08-28T10:00:00.000Z"),
        revoked_at: null,
        last_used_at: null,
        salt: "fixture-salt-must-not-render",
        digest: "fixture-digest-must-not-render",
      },
      {
        key_id: "revoked-key-id",
        project_id: "project-id",
        label: "Old key",
        created_at: new Date("2026-08-27T10:00:00.000Z"),
        revoked_at: new Date("2026-08-28T11:00:00.000Z"),
        last_used_at: null,
        salt: "another-salt-must-not-render",
        digest: "another-digest-must-not-render",
      },
    ];
    const markup = renderToStaticMarkup(<KeyInventory keys={keys} />);

    expect(markup).toContain("Production");
    expect(markup).toContain("active-key-id");
    expect(markup).toContain("Active");
    expect(markup).toContain("Revoked");
    expect(markup).not.toContain("fixture-salt-must-not-render");
    expect(markup).not.toContain("fixture-digest-must-not-render");
    expect(markup).not.toContain("<script src=");
    expect(markup).not.toContain("<img");
    expect(markup).not.toMatch(/https?:\/\//);
  });
});

describe("dashboard usage and quota", () => {
  const now = new Date("2026-08-29T12:00:00.000Z");

  it("leaves the as-of time to the reader's zone, named once (#324)", () => {
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[]}
        keys={[
          {
            key_id: "k",
            label: "K",
            project_id: null,
            revoked_at: null,
            quota_audio_seconds: null,
            consumed_audio_seconds: 1,
            expires_at: null,
            scopes: "",
          },
        ]}
        now={now}
      />,
    );
    // The server cannot know the reader's zone, so it renders only the instant
    // and LocalTime labels it after mount; "UTC" here would be Vercel's zone.
    expect(markup).toContain(
      `As of <time dateTime="${now.toISOString()}">${now.toISOString()}</time>.`,
    );
    expect(localDateTime(now, "UTC")).not.toContain("(UTC)");
    expect(localDateTime(now, "UTC")).toMatch(/UTC$/);
    expect(localDateTime(now, "Asia/Singapore")).toMatch(
      /8:00:00\sPM GMT\+8 \(Asia\/Singapore\)$/,
    );
  });

  it("renders unlimited quota without a percentage, and labels empty scopes unrestricted", () => {
    const keys: UsageKey[] = [
      {
        key_id: "unlimited-key",
        label: "Legacy unrestricted",
        project_id: "project-id",
        revoked_at: null,
        quota_audio_seconds: null,
        consumed_audio_seconds: 45,
        expires_at: null,
        scopes: "",
      },
    ];
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[{ id: "project-id", name: "Project" }]}
        keys={keys}
        now={now}
      />,
    );

    expect(markup).toContain("Unlimited — 45 seconds consumed");
    expect(markup).toContain("Unrestricted");
    expect(markup).not.toMatch(/% used/);
  });

  it("shows unattributed keys, remaining arithmetic, and expired versus revoked status", () => {
    const keys: UsageKey[] = [
      {
        key_id: "limited-key",
        label: "Limited",
        project_id: "project-id",
        revoked_at: null,
        quota_audio_seconds: 100,
        consumed_audio_seconds: 25,
        expires_at: null,
        scopes: "asr, tts",
      },
      {
        key_id: "expired-key",
        label: "Expired key",
        project_id: "project-id",
        revoked_at: null,
        quota_audio_seconds: 10,
        consumed_audio_seconds: 10,
        expires_at: "2026-08-28T12:00:00.000Z",
        scopes: "asr",
      },
      {
        key_id: "revoked-key",
        label: "Revoked key",
        project_id: null,
        revoked_at: "2026-08-28T13:00:00.000Z",
        quota_audio_seconds: 20,
        consumed_audio_seconds: 5,
        expires_at: "2026-08-28T12:00:00.000Z",
        scopes: "asr",
      },
    ];
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[
          { id: "project-id", name: "Project" },
          { id: null, name: "Unattributed" },
        ]}
        keys={keys}
        now={now}
      />,
    );

    expect(markup).toContain("1 minute 15 seconds remaining on the active key");
    expect(markup).toContain("Unattributed");
    expect(markup).toContain("Revoked key");
    expect(markup).toContain("Expired key");
    expect(markup).toContain(">Expired<");
    expect(markup).toContain(">Revoked<");
  });

  it("omits a project group that holds no keys instead of showing 0 of 0", () => {
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[
          { id: "project-id", name: "Project" },
          { id: null, name: "Unattributed" },
        ]}
        keys={[
          {
            key_id: "project-key",
            label: "Project key",
            project_id: "project-id",
            revoked_at: null,
            quota_audio_seconds: 300,
            consumed_audio_seconds: 25,
            expires_at: null,
            scopes: "asr",
          },
        ]}
        now={now}
      />,
    );

    expect(markup).not.toContain("Unattributed");
    expect(markup).not.toContain("0 of 0 seconds consumed");
  });

  it("renders audio through durationLabel, without binary float noise", () => {
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[{ id: "project-id", name: "Project" }]}
        keys={[
          {
            key_id: "float-key",
            label: "Float key",
            project_id: "project-id",
            revoked_at: null,
            quota_audio_seconds: null,
            consumed_audio_seconds: 127.05375000000001,
            expires_at: null,
            scopes: "asr",
          },
        ]}
        now={now}
      />,
    );

    expect(markup).toContain("2 minutes 7 seconds consumed");
    expect(markup).not.toContain("127.05375000000001");
  });

  it("does not render token or keystore authentication material", () => {
    const keys: (UsageKey & {
      token: string;
      secret: string;
      salt: string;
      digest: string;
    })[] = [
      {
        key_id: "safe-key-id",
        label: "Safe key",
        project_id: null,
        revoked_at: null,
        quota_audio_seconds: 60,
        consumed_audio_seconds: 20,
        expires_at: null,
        scopes: "asr",
        token: "srk_fixture-token-must-not-render",
        secret: "fixture-secret-must-not-render",
        salt: "fixture-salt-must-not-render",
        digest: "fixture-digest-must-not-render",
      },
    ];
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[{ id: null, name: "Unattributed" }]}
        keys={keys}
        now={now}
      />,
    );

    expect(markup).not.toContain("srk_fixture-token-must-not-render");
    expect(markup).not.toContain("fixture-secret-must-not-render");
    expect(markup).not.toContain("fixture-salt-must-not-render");
    expect(markup).not.toContain("fixture-digest-must-not-render");
  });

  const key = (fields: Partial<UsageKey>): UsageKey => ({
    key_id: "key",
    label: "Key",
    project_id: "project-id",
    revoked_at: null,
    quota_audio_seconds: 300,
    consumed_audio_seconds: 0,
    expires_at: null,
    scopes: "playground",
    ...fields,
  });
  const yesterday = "2026-08-28T12:00:00.000Z";
  const render = (keys: UsageKey[]) =>
    renderToStaticMarkup(
      <UsageTable
        projects={[{ id: "project-id", name: "Playground" }]}
        keys={keys}
        now={now}
      />,
    );

  // #305: unused quota on an ended key is history, not credit.
  it("never counts an expired or revoked key's unused quota as available", () => {
    const expired = key({ consumed_audio_seconds: 30, expires_at: yesterday });
    const markup = render([expired]);
    expect(markup).toContain("30 seconds consumed. Available now: nothing");
    expect(markup).toContain(
      "30 seconds of 5 minutes consumed; the rest can no longer be used",
    );
    expect(markup).not.toContain("270");

    const revokedUnlimited = key({
      key_id: "revoked",
      quota_audio_seconds: null,
      consumed_audio_seconds: 45,
      revoked_at: yesterday,
    });
    const withRevoked = render([expired, revokedUnlimited]);
    expect(withRevoked).not.toContain("Unlimited");
    expect(withRevoked).toContain("45 seconds consumed; had no limit");
    expect(withRevoked).toContain("Available now: nothing");
  });

  it("counts only active keys when several grants share a project", () => {
    const markup = render([
      key({ key_id: "a", consumed_audio_seconds: 300, expires_at: yesterday }),
      key({ key_id: "b", consumed_audio_seconds: 120, expires_at: yesterday }),
      key({ key_id: "c", consumed_audio_seconds: 50 }),
    ]);
    expect(markup).toContain(
      "7 minutes 50 seconds consumed. Available now: 4 minutes 10 seconds remaining on the active key",
    );
    expect(markup).toContain(
      "<p>7 minutes 50 seconds consumed across all keys.</p>",
    );
  });

  it("reports an over-quota key and an API key's remaining quota", () => {
    expect(
      summarizeQuota(
        [
          key({
            key_id: "over",
            quota_audio_seconds: 30,
            consumed_audio_seconds: 35,
          }),
          key({
            key_id: "api",
            quota_audio_seconds: 100,
            consumed_audio_seconds: 25,
            scopes: "",
          }),
        ],
        now,
      ),
    ).toEqual({
      consumed: 60,
      available: { kind: "seconds", remaining: 75, activeKeys: 2 },
    });
    expect(
      render([key({ quota_audio_seconds: 30, consumed_audio_seconds: 35 })]),
    ).toContain(
      "35 seconds of 30 seconds consumed; 0 seconds remaining; over quota by 5 seconds",
    );
  });

  // #327: the playground group reads in words and stays short however many
  // grants an account has used.
  it("describes keys in words and folds ended playground grants", () => {
    const wire = "asr, mode_mt, speakers_8, store_content, surface_playground";
    const ended = Array.from({ length: 40 }, (_, index) =>
      key({
        key_id: `ended-${index}`,
        consumed_audio_seconds: 60,
        expires_at: yesterday,
        scopes: wire,
      }),
    );
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[{ id: "project-id", name: "Playground", playground: true }]}
        keys={[...ended, key({ key_id: "live", scopes: wire })]}
        now={now}
      />,
    );
    expect(markup).not.toMatch(
      /speakers_|surface_|store_content|mode_mt|\basr\b/,
    );
    expect(markup).toContain(
      "Playground sessions, overlapping speech, up to 8 speakers, keeps recordings",
    );
    expect(markup).toContain("<summary>40 ended playground sessions</summary>");
    // The active grant is in view, before the fold; the ended ones are inside it.
    const fold = markup.indexOf("<details");
    expect(markup.indexOf(">Active<")).toBeLessThan(fold);
    expect(markup.slice(fold).match(/>Expired</g)).toHaveLength(40);
    expect(markup).toContain('href="/dashboard">Overview</a>');
  });

  it("never prints a scope name, even one it does not know", () => {
    expect(scopeDescription("asr, speakers_4, speakers_1")).toBe(
      "Transcription, up to 1 speaker, keeps no recordings",
    );
    expect(scopeDescription("asr, speakers_99x, beta_feature")).toBe(
      "Transcription, keeps no recordings, other limits",
    );
    expect(scopeDescription(" ")).toBe("Unrestricted");
  });

  it("explains why an empty usage view has no percentage", () => {
    const markup = renderToStaticMarkup(
      <UsageTable projects={[]} keys={[]} now={now} />,
    );
    expect(markup).toContain("Usage reporting will appear here");
    expect(markup).toContain("no usage period has started yet");
    expect(markup).not.toContain("% used");
  });

  it("does not turn an unmetered key into a zero-usage percentage", () => {
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[{ id: "project-id", name: "Project" }]}
        keys={[
          {
            key_id: "key",
            label: "Key",
            project_id: "project-id",
            revoked_at: null,
            quota_audio_seconds: 100,
            consumed_audio_seconds: 0,
            expires_at: null,
            scopes: "asr",
          },
        ]}
        now={now}
      />,
    );
    expect(markup).toContain("no usage period has started yet");
    expect(markup).not.toContain("0.0% used");
  });

  it("shows the reporting period and a named local as-of time with data", () => {
    const markup = renderToStaticMarkup(
      <UsageTable
        projects={[{ id: "project-id", name: "Project" }]}
        keys={[
          {
            key_id: "key",
            label: "Key",
            project_id: "project-id",
            revoked_at: null,
            quota_audio_seconds: 100,
            consumed_audio_seconds: 25,
            expires_at: null,
            scopes: "asr",
          },
        ]}
        now={now}
      />,
    );
    expect(markup).toContain("Period: since each key was issued");
    expect(markup).toContain('dateTime="2026-08-29T12:00:00.000Z"');
    expect(markup).toMatch(/\(.*\)/);
  });

  it("keeps a failed usage read distinct from an empty one", () => {
    const markup = renderToStaticMarkup(
      <UsageTable projects={[]} keys={[]} state="failed" />,
    );
    expect(markup).toContain("Usage reporting could not be loaded");
    expect(markup).not.toContain("no usage period has started yet");
  });
});

describe("dashboard retention panel", () => {
  it("states which way a retention change cuts, before any data loads", () => {
    // The panel fetches on mount, so a static render is its pre-data state.
    // The asymmetry is a promise to the user and must not depend on a request
    // succeeding: someone lowering their setting is entitled to know it applies
    // to what is already stored.
    const html = renderToStaticMarkup(
      <RetentionPanel storageLive={true} projects={[]} />,
    );
    expect(html).toContain(
      "Lowering this applies to recordings already kept; raising it does not.",
    );
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("renders server-provided retention settings without a loading state", () => {
    const html = renderToStaticMarkup(
      <RetentionPanel
        storageLive={true}
        projects={[{ id: "project-id", name: "Project" }]}
        initialSettings={{
          playground_retention_seconds: 2592000,
          projects: [{ project_id: "project-id", retention_seconds: 604800 }],
        }}
      />,
    );
    expect(html).toContain("30 days");
    expect(html).toContain("7 days");
    expect(html).not.toContain("Loading settings");
  });
});

vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/auth/session", () => ({
  getSessionUserFromCookies: async () => ({ id: "user", name: "Reader" }),
}));
vi.mock("@/lib/dashboard/data", () => ({
  listOrganizations: async () => [{ id: "org", name: "Personal" }],
  listApiProjects: async () => [{ id: "project", name: "Default" }],
}));
vi.mock("@/lib/playground-ledger", () => ({
  resolvePlaygroundAccount: async () => ({ provider: "github" }),
}));
vi.mock("@/lib/settings", () => ({
  getRetentionSettings: async () => ({
    playground_retention_seconds: 2592000,
    projects: [{ project_id: "project", retention_seconds: 0 }],
  }),
}));
vi.mock("@/lib/content-blob", () => ({ contentStorageIsLive: vi.fn() }));

describe("settings storage availability (#207)", () => {
  it.each([false, true])(
    "renders preferences and cleanup with storageLive=%s",
    async (storageLive) => {
      const { contentStorageIsLive } = await import("@/lib/content-blob");
      vi.mocked(contentStorageIsLive).mockReset().mockReturnValue(storageLive);
      const { default: SettingsPage } = await import(
        "@/app/dashboard/settings/page"
      );
      const html = renderToStaticMarkup(await SettingsPage());
      expect(contentStorageIsLive).toHaveBeenCalledTimes(1);
      // #328: one playground row and one API project row, each named for
      // what it controls.
      expect(html).toContain("<label>Playground recordings <select");
      expect(html).toContain("<label>API project: Default <select");
      // #329: one word for what is kept and one name for the setting.
      const text = html
        .replace(/<script[\s\S]*?<\/script>/g, "")
        .replace(/<[^>]+>/g, " ");
      expect(text).toContain("How long recordings are kept");
      expect(text).not.toMatch(/histor|retention/i);
      expect(html.match(/<select/g)).toHaveLength(2);
      for (const choice of ["Off", "7 days", "30 days", "90 days"])
        expect(html.split(`>${choice}</option>`)).toHaveLength(3);
      expect(html).toContain(
        '<option value="2592000" selected="">30 days</option>',
      );
      expect(html).toContain('<option value="0" selected="">Off</option>');
      expect(html).toContain(
        "Lowering this applies to recordings already kept; raising it does not.",
      );
      expect(html).toContain(">Erase playground recordings</button>");
      expect(html).toContain(">Delete account</button>");
      expect(html).toContain(">Sign out</button>");
      expect(html.indexOf('id="account-heading"')).toBeLessThan(
        html.indexOf('id="organizations-heading"'),
      );
      for (const copy of [
        "Recordings are not available yet. Changing this preference does not start keeping them.",
        "Choose how long to keep recordings once they are available.",
        "Existing recordings can still be erased",
        "Physical deletion may remain pending.",
      ]) {
        expect(html.includes(copy)).toBe(!storageLive);
      }
    },
  );
});
