ALTER TABLE "activity_ban_scopes_archive" DROP CONSTRAINT "activity_ban_scopes_archive_activity_id_activities_id_fkey";--> statement-breakpoint
ALTER TABLE "users" RENAME COLUMN "session_generation" TO "auth_generation";--> statement-breakpoint
ALTER TABLE "email_change_recoveries_archive" ADD COLUMN "archived_by_removal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users_archive" ADD COLUMN "auth_generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_ban_scopes_archive" DROP COLUMN "activity_id";--> statement-breakpoint
CREATE INDEX "email_change_recoveries_archive_user_id_index" ON "email_change_recoveries_archive" ("user_id");