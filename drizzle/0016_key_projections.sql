CREATE TABLE "key_projections" (
	"key_id" text PRIMARY KEY NOT NULL,
	"surface" text NOT NULL,
	"state" text NOT NULL,
	"owner_user_id" text,
	"project_id" uuid,
	"revoke_stamp" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error_class" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "key_projections_surface" CHECK ("key_projections"."surface" in ('api', 'playground')),
	CONSTRAINT "key_projections_state" CHECK ("key_projections"."state" in ('prepared', 'active', 'revoke_pending', 'revoked')),
	CONSTRAINT "key_projections_revoke_stamp" CHECK (("key_projections"."state" in ('revoke_pending', 'revoked')) = ("key_projections"."revoke_stamp" is not null))
);
--> statement-breakpoint
CREATE INDEX "key_projections_due" ON "key_projections" USING btree ("next_attempt_at") WHERE "key_projections"."state" in ('prepared', 'revoke_pending');--> statement-breakpoint
CREATE INDEX "key_projections_owner" ON "key_projections" USING btree ("owner_user_id") WHERE "key_projections"."owner_user_id" is not null;--> statement-breakpoint
INSERT INTO "key_projections" ("key_id", "surface", "state", "owner_user_id", "project_id", "revoke_stamp", "created_at", "updated_at")
SELECT k."key_id",
	CASE WHEN g."key_id" IS NULL THEN 'api' ELSE 'playground' END,
	CASE WHEN k."revoked_at" IS NULL THEN 'active' ELSE 'revoked' END,
	k."created_by_user_id",
	k."project_id",
	CASE WHEN k."revoked_at" IS NULL THEN NULL
		ELSE to_char(k."revoked_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00:00"') END,
	k."created_at",
	now()
FROM "api_keys" k LEFT JOIN "playground_grants" g ON g."key_id" = k."key_id";
