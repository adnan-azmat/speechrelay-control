ALTER TABLE "playground_grants" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "playground_grants" ADD COLUMN "state" text DEFAULT 'active' NOT NULL;