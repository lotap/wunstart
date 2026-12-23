CREATE INDEX "activities_archive_user_id_index" ON "activities_archive" ("user_id");--> statement-breakpoint
CREATE INDEX "activities_archive_anon_id_index" ON "activities_archive" ("anon_id");--> statement-breakpoint
CREATE INDEX "anons_archive_id_archive_id_index" ON "anons_archive" ("id","archive_id");--> statement-breakpoint
CREATE INDEX "anons_archive_user_id_index" ON "anons_archive" ("user_id");--> statement-breakpoint
CREATE INDEX "bans_archive_user_id_index" ON "bans_archive" ("user_id");--> statement-breakpoint
CREATE INDEX "bans_archive_anon_id_index" ON "bans_archive" ("anon_id");--> statement-breakpoint
CREATE INDEX "email_verifications_expires_at_index" ON "email_verifications" ("expires_at");--> statement-breakpoint
CREATE INDEX "email_verifications_anon_id_index" ON "email_verifications" ("anon_id");--> statement-breakpoint
CREATE INDEX "email_verifications_user_id_index" ON "email_verifications" ("user_id");--> statement-breakpoint
CREATE INDEX "email_verifications_archive_id_index" ON "email_verifications_archive" ("id");--> statement-breakpoint
CREATE INDEX "email_verifications_archive_anon_id_index" ON "email_verifications_archive" ("anon_id");--> statement-breakpoint
CREATE INDEX "email_verifications_archive_user_id_index" ON "email_verifications_archive" ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_user_id_created_at_index" ON "sessions" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_archive_user_id_index" ON "sessions_archive" ("user_id");--> statement-breakpoint
CREATE INDEX "users_archive_id_archive_id_index" ON "users_archive" ("id","archive_id");