CREATE TABLE "rate_limit_hits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bucket" text NOT NULL,
	"client_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limit_salt" (
	"id" integer PRIMARY KEY NOT NULL,
	"salt" text NOT NULL,
	CONSTRAINT "rate_limit_salt_single_row" CHECK ("rate_limit_salt"."id" = 1)
);
--> statement-breakpoint
INSERT INTO "rate_limit_salt" ("id", "salt")
VALUES (1, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));
--> statement-breakpoint
CREATE INDEX "rate_limit_hits_lookup" ON "rate_limit_hits" USING btree ("bucket","client_hash","created_at");--> statement-breakpoint
CREATE INDEX "rate_limit_hits_created_at" ON "rate_limit_hits" USING btree ("created_at");
