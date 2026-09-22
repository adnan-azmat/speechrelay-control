import type { RetentionSeconds } from "@/lib/retention";

export type HistorySession = {
  session_id: string;
  mode: string;
  started_at: string;
  audio_seconds: number;
  retention_seconds: RetentionSeconds;
};

/**
 * How far history discovery got on one request (#215). `complete` is the only
 * status that confirms every stored session was checked; `partial` means more
 * work remains, and `inserted` counts sessions committed before any failure.
 */
export type SyncProgress =
  | { status: "unconfigured"; inserted: 0 }
  | { status: "failed"; inserted: number }
  | {
      status: "partial";
      inserted: number;
      reason: "budget" | "busy" | "retry";
      retryAfterSeconds: number;
    }
  | { status: "complete"; inserted: number };

export type HistoryResult =
  | {
      ok: true;
      sessions: HistorySession[];
      /** The legacy field; a producer that sends only this cannot prove a full check. */
      sync: "complete" | "unconfigured" | "failed";
      /** Null when the producer sent none or one this client does not understand. */
      syncProgress: SyncProgress | null;
      nextCursor: string | null;
    }
  | { ok: false; authenticationRequired?: true };

export type RetentionSettings = {
  playground_retention_seconds: RetentionSeconds;
  projects: Array<{
    project_id: string;
    retention_seconds: RetentionSeconds;
  }>;
};

/**
 * One session shaped for its detail page. Dates are ISO strings because the
 * page is a server component that hands this to a client time element.
 */
export type SessionDetailView = {
  session_id: string;
  mode: string;
  started_at: string;
  ended_at: string;
  audio_seconds: number;
  retention_seconds: RetentionSeconds;
  has_audio: boolean;
  source: string;
  transcript_status: "none" | "empty" | "stored";
};
