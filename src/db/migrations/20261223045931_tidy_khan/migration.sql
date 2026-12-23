ALTER INDEX "activity_ban_scopes_activity_scope_unique" RENAME TO "activity_ban_scopes_activity_id_scope_index";--> statement-breakpoint
ALTER INDEX "email_change_recoveries_user_unique" RENAME TO "email_change_recoveries_user_id_index";--> statement-breakpoint
ALTER INDEX "user_restore_grants_users_archive_kind_unique" RENAME TO "user_restore_grants_users_archive_id_kind_index";