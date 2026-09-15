CREATE TABLE "content_deletions" (
	"owner" text NOT NULL,
	"session_id" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"settle_after" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	CONSTRAINT "content_deletions_owner_session_id_pk" PRIMARY KEY("owner","session_id")
);
--> statement-breakpoint
CREATE INDEX "content_deletions_pending" ON "content_deletions" USING btree ("completed_at","owner");--> statement-breakpoint
-- Sessions deleted before #104 had their blob path cleared but their blobs kept.
INSERT INTO "content_deletions" ("owner", "session_id", "requested_at", "settle_after")
SELECT CASE WHEN "surface" = 'playground' THEN "key_id" ELSE coalesce("project_id"::text, "key_id") END,
  "session_id", "deleted_at", "deleted_at"
FROM "stored_sessions" WHERE "deleted_at" IS NOT NULL
ON CONFLICT DO NOTHING;