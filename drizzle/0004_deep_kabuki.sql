CREATE TABLE "playground_grants" (
	"key_id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"quota_audio_seconds" bigint NOT NULL,
	"settled_audio_seconds" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playground_ledger" (
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"consumed_audio_seconds" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playground_ledger_provider_provider_account_id_pk" PRIMARY KEY("provider","provider_account_id")
);
