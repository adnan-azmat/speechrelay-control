CREATE TABLE "content_sweep_state" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_cursor" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
