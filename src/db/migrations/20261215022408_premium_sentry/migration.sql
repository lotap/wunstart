ALTER TABLE "activities" ALTER COLUMN "failed_credential" SET DATA TYPE text USING "failed_credential"::text;--> statement-breakpoint
ALTER TABLE "activities_archive" ALTER COLUMN "failed_credential" SET DATA TYPE text USING "failed_credential"::text;--> statement-breakpoint
ALTER TABLE "auth_attempts" ALTER COLUMN "target" SET DATA TYPE text USING "target"::text;--> statement-breakpoint
ALTER TABLE "bans" ALTER COLUMN "failed_credential" SET DATA TYPE text USING "failed_credential"::text;--> statement-breakpoint
ALTER TABLE "bans_archive" ALTER COLUMN "failed_credential" SET DATA TYPE text USING "failed_credential"::text;--> statement-breakpoint
ALTER TABLE "email_verifications" ALTER COLUMN "email" SET DATA TYPE text USING "email"::text;--> statement-breakpoint
ALTER TABLE "email_verifications_archive" ALTER COLUMN "email" SET DATA TYPE text USING "email"::text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" SET DATA TYPE text USING "email"::text;--> statement-breakpoint
ALTER TABLE "users_archive" ALTER COLUMN "email" SET DATA TYPE text USING "email"::text;