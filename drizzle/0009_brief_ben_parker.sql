CREATE TABLE "playground_settings" (
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"retention_seconds" integer DEFAULT 2592000 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playground_settings_provider_provider_account_id_pk" PRIMARY KEY("provider","provider_account_id"),
	CONSTRAINT "playground_settings_retention_choice" CHECK ("playground_settings"."retention_seconds" in (0, 604800, 2592000, 7776000))
);
--> statement-breakpoint
CREATE TABLE "stored_sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"surface" text NOT NULL,
	"key_id" text NOT NULL,
	"provider" text,
	"provider_account_id" text,
	"project_id" uuid,
	"mode" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"audio_seconds" double precision DEFAULT 0 NOT NULL,
	"audio_blob_path" text,
	"transcript_text" text,
	"retention_seconds" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stored_sessions_owner_shape" CHECK (("stored_sessions"."surface" = 'playground' and "stored_sessions"."provider" is not null and "stored_sessions"."provider_account_id" is not null and "stored_sessions"."project_id" is null)
          or ("stored_sessions"."surface" = 'api' and "stored_sessions"."project_id" is not null and "stored_sessions"."provider" is null and "stored_sessions"."provider_account_id" is null)),
	CONSTRAINT "stored_sessions_retention_choice" CHECK ("stored_sessions"."retention_seconds" in (604800, 2592000, 7776000))
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "content_retention_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stored_sessions" ADD CONSTRAINT "stored_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stored_sessions_playground" ON "stored_sessions" USING btree ("provider","provider_account_id","started_at");--> statement-breakpoint
CREATE INDEX "stored_sessions_project" ON "stored_sessions" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE INDEX "stored_sessions_expires_at" ON "stored_sessions" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_content_retention_choice" CHECK ("projects"."content_retention_seconds" in (0, 604800, 2592000, 7776000));
