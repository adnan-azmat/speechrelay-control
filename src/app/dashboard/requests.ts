import type { RetentionSeconds } from "@/lib/retention";

// Dashboard requests never throw: a rejected fetch (offline, aborted) and an
// error status are the same failure to the user, and an unhandled rejection
// would leave a button stuck mid-action.

export type HistorySession = {
  session_id: string;
  mode: string;
  started_at: string;
  audio_seconds: number;
  retention_seconds: RetentionSeconds;
};

export type HistoryResult =
  | {
      ok: true;
      sessions: HistorySession[];
      sync: "complete" | "unconfigured" | "failed";
      nextCursor: string | null;
    }
  | { ok: false };

type Fetch = typeof fetch;

async function json(
  fetchImpl: Fetch,
  url: string,
  init?: RequestInit,
): Promise<unknown> {
  try {
    const response = await fetchImpl(url, init);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

const sessionUrl = (sessionId: string) =>
  `/api/sessions/${encodeURIComponent(sessionId)}`;

export async function loadHistory(
  cursor: string | null = null,
  fetchImpl: Fetch = fetch,
): Promise<HistoryResult> {
  const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const body = (await json(fetchImpl, `/api/sessions${query}`)) as {
    sessions?: HistorySession[];
    sync?: string;
    next_cursor?: string | null;
  } | null;
  if (!body || !Array.isArray(body.sessions)) return { ok: false };
  const sync = body.sync;
  if (sync !== "complete" && sync !== "unconfigured" && sync !== "failed") {
    return { ok: false };
  }
  return {
    ok: true,
    sessions: body.sessions,
    sync,
    nextCursor: body.next_cursor ?? null,
  };
}

export async function deleteStoredSession(
  sessionId: string,
  fetchImpl: Fetch = fetch,
): Promise<boolean> {
  try {
    return (await fetchImpl(sessionUrl(sessionId), { method: "DELETE" })).ok;
  } catch {
    return false;
  }
}

/** The plain-text transcript, or null when it cannot be loaded. */
export async function loadTranscript(
  sessionId: string,
  fetchImpl: Fetch = fetch,
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${sessionUrl(sessionId)}/download`);
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

export async function erasePlaygroundHistory(
  fetchImpl: Fetch = fetch,
): Promise<"pending" | "complete" | null> {
  const body = (await json(fetchImpl, "/api/account/content-erasure", {
    method: "POST",
  })) as { status?: string } | null;
  return body?.status === "pending" || body?.status === "complete"
    ? body.status
    : null;
}

export type AccountDeletionResponse =
  | { status: "deleted"; redirect_to: string }
  | { status: "pending"; message: string }
  | { status: "blocked"; message: string }
  | null;

export async function deleteAccount(
  confirmation: string,
  fetchImpl: Fetch = fetch,
): Promise<AccountDeletionResponse> {
  try {
    const response = await fetchImpl("/api/account/deletion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmation }),
    });
    const body = (await response.json()) as {
      status?: string;
      redirect_to?: string;
      message?: string;
      error?: { code?: string; message?: string };
    };
    if (response.ok && body.status === "deleted" && body.redirect_to) {
      return { status: "deleted", redirect_to: body.redirect_to };
    }
    if (response.status === 202 && body.status === "pending") {
      return {
        status: "pending",
        message: body.message ?? "Deletion is queued.",
      };
    }
    if (
      response.status === 409 &&
      body.error?.code === "organization_members"
    ) {
      return {
        status: "blocked",
        message:
          body.error.message ??
          "Account deletion is blocked by an organization with other members.",
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Saves a retention choice and returns the value the server persisted. */
export async function saveRetention(
  setting:
    | { surface: "playground"; retention_seconds: RetentionSeconds }
    | {
        surface: "api";
        project_id: string;
        retention_seconds: RetentionSeconds;
      },
  fetchImpl: Fetch = fetch,
): Promise<RetentionSeconds | null> {
  const body = (await json(fetchImpl, "/api/settings/retention", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(setting),
  })) as { retention_seconds?: RetentionSeconds } | null;
  return body?.retention_seconds ?? null;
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
