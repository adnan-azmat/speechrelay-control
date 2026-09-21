import type { RetentionSeconds } from "@/lib/retention";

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

export type RetentionSettings = {
  playground_retention_seconds: RetentionSeconds;
  projects: Array<{
    project_id: string;
    retention_seconds: RetentionSeconds;
  }>;
};
