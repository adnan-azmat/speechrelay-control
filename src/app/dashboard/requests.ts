import { isRetentionChoice, type RetentionSeconds } from "@/lib/retention";
import type {
  HistoryResult,
  HistorySession,
  RetentionSettings,
  SyncProgress,
} from "@/lib/dashboard/types";

export type {
  HistoryResult,
  HistorySession,
  SyncProgress,
} from "@/lib/dashboard/types";

type Fetch = typeof fetch;

const sessionUrl = (sessionId: string) =>
  `/api/sessions/${encodeURIComponent(sessionId)}`;

export const sessionsSignIn = `/signin?${new URLSearchParams({ callbackUrl: "/dashboard/sessions" })}`;

// Longer than the server's own 10 s budgets for history sync and for a
// delete's blob retry, so a slow but working server is not cut off.
export const HISTORY_DEADLINE_MS = 20_000;

/**
 * Runs `work` until it settles, `signal` aborts, or `ms` passes, whichever is
 * first; the last two give `stopped(reason)`. The race, not the abort, ends
 * the wait, so a fetch or a response body that ignores abort cannot hold the
 * caller (#291).
 */
async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  stopped: (reason: "timeout" | "network") => T,
  ms: number,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let cancel!: () => void;
  const stop = new Promise<T>((resolve) => {
    cancel = () => {
      controller.abort();
      resolve(stopped("network"));
    };
    timer = setTimeout(() => {
      controller.abort();
      resolve(stopped("timeout"));
    }, ms);
  });
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    return await Promise.race([stop, work(controller.signal)]);
  } finally {
    clearTimeout(timer!);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
}

export function loadHistory(
  cursor: string | null = null,
  fetchImpl: Fetch = fetch,
): Promise<HistoryResult> {
  const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return withDeadline<HistoryResult>(
    (bound) => readHistory(`/api/sessions${query}`, fetchImpl, bound),
    () => ({ ok: false }),
    HISTORY_DEADLINE_MS,
  );
}

async function readHistory(
  url: string,
  fetchImpl: Fetch,
  signal: AbortSignal,
): Promise<HistoryResult> {
  let body: {
    sessions?: HistorySession[];
    sync?: string;
    sync_progress?: unknown;
    next_cursor?: string | null;
  } | null;
  try {
    if (signal.aborted) return { ok: false };
    const response = await fetchImpl(url, { signal });
    if (response.status === 401)
      return { ok: false, authenticationRequired: true };
    body = response.ok ? await response.json() : null;
  } catch {
    return { ok: false };
  }
  if (!body || !Array.isArray(body.sessions)) return { ok: false };
  const sync = body.sync;
  if (sync !== "complete" && sync !== "unconfigured" && sync !== "failed") {
    return { ok: false };
  }
  return {
    ok: true,
    sessions: body.sessions,
    sync,
    syncProgress: parseSyncProgress(body.sync_progress),
    nextCursor: body.next_cursor ?? null,
  };
}

// Anything but an exact, well-formed value is treated as absent, which the
// panel shows as an unconfirmed check rather than as an error or as complete.
function parseSyncProgress(value: unknown): SyncProgress | null {
  const progress = record(value);
  const inserted = progress.inserted;
  if (
    typeof inserted !== "number" ||
    !Number.isInteger(inserted) ||
    inserted < 0
  )
    return null;
  switch (progress.status) {
    case "unconfigured":
      return inserted === 0 ? { status: "unconfigured", inserted: 0 } : null;
    case "failed":
    case "complete":
      return { status: progress.status, inserted };
    case "partial": {
      const { reason, retryAfterSeconds } = progress;
      if (
        (reason !== "budget" && reason !== "busy" && reason !== "retry") ||
        typeof retryAfterSeconds !== "number" ||
        !Number.isInteger(retryAfterSeconds) ||
        retryAfterSeconds < 1 ||
        retryAfterSeconds > 3600
      )
        return null;
      return { status: "partial", inserted, reason, retryAfterSeconds };
    }
    default:
      return null;
  }
}

/**
 * What a delete request established. `gone` is a 404: the session is not
 * visible to this account any more, which a repeated press also produces, so
 * the page treats it like a deletion. A lost response or a server error
 * proves nothing either way (the delete may have been applied), so it is
 * `uncertain`, never "still stored". So is a request that outlives the
 * deadline: it is never repeated by itself.
 */
export type DeleteOutcome =
  | "deleted"
  | "gone"
  | "authentication-required"
  | "rejected"
  | "uncertain";

export function deleteStoredSession(
  sessionId: string,
  fetchImpl: Fetch = fetch,
): Promise<DeleteOutcome> {
  return withDeadline(
    async (bound): Promise<DeleteOutcome> => {
      let status: number;
      try {
        // Only the status is read: a 204 has no body to wait for.
        status = (
          await fetchImpl(sessionUrl(sessionId), {
            method: "DELETE",
            signal: bound,
          })
        ).status;
      } catch {
        return "uncertain";
      }
      if (status >= 200 && status < 300) return "deleted";
      if (status === 404) return "gone";
      if (status === 401) return "authentication-required";
      return status >= 500 ? "uncertain" : "rejected";
    },
    () => "uncertain",
    HISTORY_DEADLINE_MS,
  );
}

export type MutationResult<T> =
  | { kind: "success"; value: T }
  | { kind: "authentication-required" }
  | { kind: "rejected"; code: string; status: number }
  | {
      kind: "uncertain";
      reason: "timeout" | "network" | "server" | "invalid-response";
    };

export const settingsSignIn = `/signin?${new URLSearchParams({ callbackUrl: "/dashboard/settings" })}`;
export const uncertainRequest =
  "We could not confirm whether this request completed. Check the current state before trying again.";

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};

// The deadline includes body consumption, even if a fetch implementation ignores abort.
async function boundedRequest<T>(
  url: string,
  init: RequestInit,
  parse: (body: unknown, status: number) => T | undefined,
  fetchImpl: Fetch,
  signal?: AbortSignal,
  account = false,
): Promise<MutationResult<T>> {
  const request = async (bound: AbortSignal): Promise<MutationResult<T>> => {
    try {
      if (bound.aborted) return { kind: "uncertain", reason: "network" };
      const response = await fetchImpl(url, {
        ...init,
        signal: bound,
      });
      if (response.status === 401) return { kind: "authentication-required" };
      if (response.status >= 500)
        return { kind: "uncertain", reason: "server" };
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        if (response.status === 400 || response.status === 403) {
          return {
            kind: "rejected",
            code: "request_rejected",
            status: response.status,
          };
        }
        return { kind: "uncertain", reason: "invalid-response" };
      }
      const code = record(record(body).error).code;
      if (response.status === 400 || response.status === 403) {
        return {
          kind: "rejected",
          code:
            typeof code === "string" &&
            ["bad_request", "forbidden", "invalid_origin"].includes(code)
              ? code
              : "request_rejected",
          status: response.status,
        };
      }
      if (
        response.ok ||
        (account && response.status === 409 && code === "organization_members")
      ) {
        const value = parse(body, response.status);
        if (value !== undefined) return { kind: "success", value };
      }
      return { kind: "uncertain", reason: "invalid-response" };
    } catch {
      return { kind: "uncertain", reason: "network" };
    }
  };
  return withDeadline(
    request,
    (reason) => ({ kind: "uncertain", reason }),
    10_000,
    signal,
  );
}

const erasureStatus = (body: unknown) => {
  const status = record(body).status;
  return status === "pending" || status === "complete" ? status : undefined;
};

export function erasePlaygroundHistory(
  fetchImpl: Fetch = fetch,
  signal?: AbortSignal,
) {
  return boundedRequest(
    "/api/account/content-erasure",
    { method: "POST" },
    erasureStatus,
    fetchImpl,
    signal,
  );
}

export function loadErasureStatus(
  fetchImpl: Fetch = fetch,
  signal?: AbortSignal,
) {
  return boundedRequest(
    "/api/account/content-erasure",
    { cache: "no-store" },
    erasureStatus,
    fetchImpl,
    signal,
  );
}

export type AccountDeletionResponse =
  | { status: "deleted"; redirect_to: string }
  | { status: "pending"; message: string }
  | { status: "blocked"; message: string };

export function deleteAccount(
  confirmation: string,
  fetchImpl: Fetch = fetch,
  signal?: AbortSignal,
) {
  return boundedRequest<AccountDeletionResponse>(
    "/api/account/deletion",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmation }),
    },
    (body, status) => {
      const value = record(body);
      if (
        status === 409 &&
        record(value.error).code === "organization_members"
      ) {
        return {
          status: "blocked",
          message:
            "You own an organization with other members; account deletion would strand their content.",
        };
      }
      if (
        status === 200 &&
        value.status === "deleted" &&
        value.redirect_to === "/signin?deleted=1"
      ) {
        return { status: "deleted", redirect_to: value.redirect_to };
      }
      if (
        status === 202 &&
        value.status === "pending" &&
        typeof value.message === "string"
      ) {
        return {
          status: "pending",
          message:
            "Deletion is queued until the stored content can be removed. You can retry from settings.",
        };
      }
      return undefined;
    },
    fetchImpl,
    signal,
    true,
  );
}

export function saveRetention(
  setting:
    | { surface: "playground"; retention_seconds: RetentionSeconds }
    | {
        surface: "api";
        project_id: string;
        retention_seconds: RetentionSeconds;
      },
  fetchImpl: Fetch = fetch,
  signal?: AbortSignal,
) {
  return boundedRequest(
    "/api/settings/retention",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(setting),
    },
    (body) => {
      const value = record(body).retention_seconds;
      return isRetentionChoice(value) ? value : undefined;
    },
    fetchImpl,
    signal,
  );
}

export function loadRetention(fetchImpl: Fetch = fetch, signal?: AbortSignal) {
  return boundedRequest<RetentionSettings>(
    "/api/settings/retention",
    { cache: "no-store" },
    (body) => {
      const value = record(body);
      if (
        !isRetentionChoice(value.playground_retention_seconds) ||
        !Array.isArray(value.projects)
      )
        return undefined;
      const projects: RetentionSettings["projects"] = [];
      for (const item of value.projects) {
        const project = record(item);
        if (
          typeof project.project_id !== "string" ||
          !isRetentionChoice(project.retention_seconds)
        )
          return undefined;
        projects.push({
          project_id: project.project_id,
          retention_seconds: project.retention_seconds,
        });
      }
      return {
        playground_retention_seconds: value.playground_retention_seconds,
        projects,
      };
    },
    fetchImpl,
    signal,
  );
}

/**
 * Runs at most one action per key at a time. React state updates land after a
 * second click can already have fired, so a disabled button alone does not
 * stop a duplicate request.
 */
export function singleFlight() {
  const running = new Set<string>();
  return async function run<T>(
    key: string,
    action: () => Promise<T>,
  ): Promise<T | undefined> {
    if (running.has(key)) return undefined;
    running.add(key);
    try {
      return await action();
    } finally {
      running.delete(key);
    }
  };
}

/**
 * What a download press established (#299). Followed as a plain link, a
 * failed download replaced the page with the route's raw JSON. The page now
 * asks first and stays put: a transcript arrives as a file to save, audio as
 * a freshly signed storage link (never proxied through this app), and a
 * failure as a reason the page can explain.
 */
export type DownloadOutcome =
  | { kind: "file"; blob: Blob; filename: string }
  | { kind: "link"; url: string }
  | {
      kind: "failed";
      reason: "authentication-required" | "gone" | "unavailable";
    };

const unavailable = { kind: "failed", reason: "unavailable" } as const;

// The route quotes the file name it sets; anything else falls back to a
// generic name rather than trusting an unexpected header.
function attachmentName(header: string | null, fallback: string) {
  return /filename="([^"\\/]+)"/.exec(header ?? "")?.[1] ?? fallback;
}

/**
 * `href` is the download link as rendered. Audio asks the route for its
 * signed link as JSON (`link=1`) instead of following the 303, so a failure
 * is a status the page can read rather than a navigation.
 */
export function requestDownload(
  href: string,
  fetchImpl: Fetch = fetch,
): Promise<DownloadOutcome> {
  const url = new URL(href, "http://relative.invalid");
  const audio = url.searchParams.get("format") === "audio";
  if (audio) url.searchParams.set("link", "1");
  return withDeadline<DownloadOutcome>(
    async (bound) => {
      try {
        const response = await fetchImpl(`${url.pathname}${url.search}`, {
          signal: bound,
        });
        if (response.status === 401)
          return { kind: "failed", reason: "authentication-required" };
        if (response.status === 404) return { kind: "failed", reason: "gone" };
        if (!response.ok) return unavailable;
        if (audio) {
          const link = record(await response.json()).url;
          return typeof link === "string" && link.startsWith("https://")
            ? { kind: "link", url: link }
            : unavailable;
        }
        return {
          kind: "file",
          blob: await response.blob(),
          filename: attachmentName(
            response.headers.get("content-disposition"),
            url.searchParams.get("format") === "json"
              ? "transcript.jsonl"
              : "transcript.txt",
          ),
        };
      } catch {
        return unavailable;
      }
    },
    () => unavailable,
    HISTORY_DEADLINE_MS,
  );
}
