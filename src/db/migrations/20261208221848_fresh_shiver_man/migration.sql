CREATE TYPE "restore_grant_kinds" AS ENUM('CURRENT', 'ANCHOR');--> statement-breakpoint
CREATE TABLE "user_restore_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"users_archive_id" bigint NOT NULL,
	"kind" "restore_grant_kinds" NOT NULL,
	"email" varchar(254) NOT NULL,
	"code_hash" text NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"window_expires_at" timestamp with time zone NOT NULL,
	"restored_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "user_restore_grants_users_archive_kind_unique" ON "user_restore_grants" ("users_archive_id","kind");--> statement-breakpoint
ALTER TABLE "user_restore_grants" ADD CONSTRAINT "user_restore_grants_jPBpLQcJomOb_fkey" FOREIGN KEY ("users_archive_id") REFERENCES "users_archive"("archive_id");