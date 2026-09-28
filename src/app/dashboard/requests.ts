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

export async function loadHistory(
  cursor: string | null = null,
  fetchImpl: Fetch = fetch,
): Promise<HistoryResult> {
  const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  let body: {
    sessions?: HistorySession[];
    sync?: string;
    sync_progress?: unknown;
    next_cursor?: string | null;
  } | null;
  try {
    const response = await fetchImpl(`/api/sessions${query}`);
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
 * `uncertain`, never "still stored".
 */
export type DeleteOutcome =
  | "deleted"
  | "gone"
  | "authentication-required"
  | "rejected"
  | "uncertain";

export async function deleteStoredSession(
  sessionId: string,
  fetchImpl: Fetch = fetch,
): Promise<DeleteOutcome> {
  let status: number;
  try {
    status = (await fetchImpl(sessionUrl(sessionId), { method: "DELETE" }))
      .status;
  } catch {
    return "uncertain";
  }
  if (status >= 200 && status < 300) return "deleted";
  if (status === 404) return "gone";
  if (status === 401) return "authentication-required";
  return status >= 500 ? "uncertain" : "rejected";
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
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let cancel!: () => void;
  const stopped = new Promise<MutationResult<T>>((resolve) => {
    cancel = () => {
      controller.abort();
      resolve({ kind: "uncertain", reason: "network" });
    };
    timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: "uncertain", reason: "timeout" });
    }, 10_000);
  });
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const request = async (): Promise<MutationResult<T>> => {
    try {
      if (controller.signal.aborted)
        return { kind: "uncertain", reason: "network" };
      const response = await fetchImpl(url, {
        ...init,
        signal: controller.signal,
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
  try {
    return await Promise.race([stopped, request()]);
  } finally {
    clearTimeout(timer!);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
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
