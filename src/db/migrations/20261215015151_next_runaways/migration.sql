ALTER TABLE "email_change_recoveries" ALTER COLUMN "anchor_email" SET DATA TYPE text USING "anchor_email"::text;--> statement-breakpoint
ALTER TABLE "email_change_recoveries_archive" ALTER COLUMN "anchor_email" SET DATA TYPE text USING "anchor_email"::text;--> statement-breakpoint
ALTER TABLE "user_restore_grants" ALTER COLUMN "email" SET DATA TYPE text USING "email"::text;