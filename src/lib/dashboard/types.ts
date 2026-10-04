import type { RetentionSeconds } from "@/lib/retention";
import type { TranscriptTurn } from "@/lib/transcript";

export type HistorySession = {
  session_id: string;
  mode: string;
  started_at: string;
  audio_seconds: number;
  retention_seconds: RetentionSeconds;
  /** When the content stops being available: the shorter of the stored and
      current retention, from the server (#312). Absent from an older
      response, and then shown as unknown rather than computed here. */
  expires_at?: string;
  /** Absent from an older response; the row then offers both downloads. */
  has_audio?: boolean;
  has_transcript?: boolean;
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
  /** The effective deadline, as in `HistorySession.expires_at` (#312). */
  expires_at: string | null;
  has_audio: boolean;
  source: string;
  transcript_status: "none" | "empty" | "stored";
  /** Completed speech in spoken order; empty unless the status is `stored`. */
  turns: TranscriptTurn[];
};
