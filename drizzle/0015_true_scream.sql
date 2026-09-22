CREATE TABLE "content_scan_progress" (
	"purpose" text NOT NULL,
	"storage_identity" text NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_id" text NOT NULL,
	"tier" text NOT NULL,
	"generation" bigint DEFAULT 0 NOT NULL,
	"continuation_token" text,
	"restart_required" boolean DEFAULT false NOT NULL,
	"page_entries" jsonb,
	"page_next_token" text,
	"page_index" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"next_scan_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_served_at" timestamp with time zone,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_scan_progress_pk" PRIMARY KEY("purpose","storage_identity","owner_kind","owner_id","tier"),
	CONSTRAINT "content_scan_progress_purpose" CHECK ("content_scan_progress"."purpose" IN ('history', 'retention')),
	CONSTRAINT "content_scan_progress_storage_identity" CHECK ("content_scan_progress"."storage_identity" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "content_scan_progress_owner_kind" CHECK ("content_scan_progress"."owner_kind" IN ('playground', 'api')),
	CONSTRAINT "content_scan_progress_tier" CHECK ("content_scan_progress"."tier" IN ('7d', '30d', '90d')),
	CONSTRAINT "content_scan_progress_generation" CHECK ("content_scan_progress"."generation" >= 0),
	CONSTRAINT "content_scan_progress_page_index" CHECK ("content_scan_progress"."page_index" >= 0),
	CONSTRAINT "content_scan_progress_lease" CHECK (("content_scan_progress"."lease_id" IS NULL) = ("content_scan_progress"."lease_until" IS NULL)),
	CONSTRAINT "content_scan_progress_page" CHECK (("content_scan_progress"."page_entries" IS NULL AND "content_scan_progress"."page_index" = 0 AND "content_scan_progress"."page_next_token" IS NULL)
        OR ("content_scan_progress"."page_entries" IS NOT NULL AND jsonb_typeof("content_scan_progress"."page_entries") = 'array'
          AND jsonb_array_length("content_scan_progress"."page_entries") <= 25
          AND "content_scan_progress"."page_index" <= jsonb_array_length("content_scan_progress"."page_entries")))
);
--> statement-breakpoint
CREATE TABLE "content_scan_retry" (
	"purpose" text NOT NULL,
	"storage_identity" text NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_id" text NOT NULL,
	"tier" text NOT NULL,
	"blob_prefix" text NOT NULL,
	"session_id" text,
	"reason" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_generation" bigint NOT NULL,
	CONSTRAINT "content_scan_retry_pk" PRIMARY KEY("purpose","storage_identity","owner_kind","owner_id","tier","blob_prefix"),
	CONSTRAINT "content_scan_retry_reason" CHECK ("content_scan_retry"."reason" IN ('missing', 'malformed', 'oversized', 'transient', 'owner_mismatch')),
	CONSTRAINT "content_scan_retry_attempts" CHECK ("content_scan_retry"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "content_scan_retry" ADD CONSTRAINT "content_scan_retry_progress_fk" FOREIGN KEY ("purpose","storage_identity","owner_kind","owner_id","tier") REFERENCES "public"."content_scan_progress"("purpose","storage_identity","owner_kind","owner_id","tier") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_scan_schedule" ON "content_scan_progress" USING btree ("purpose","storage_identity","last_served_at");--> statement-breakpoint
CREATE INDEX "content_scan_retry_due" ON "content_scan_retry" USING btree ("purpose","storage_identity","next_attempt_at");