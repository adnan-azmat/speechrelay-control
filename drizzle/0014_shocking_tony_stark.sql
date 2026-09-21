ALTER TABLE "api_access_waitlist" ADD COLUMN "name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_access_waitlist" ALTER COLUMN "name" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "api_access_waitlist" ADD COLUMN "organization" text;
