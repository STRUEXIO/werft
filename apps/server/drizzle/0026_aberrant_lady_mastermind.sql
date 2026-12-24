CREATE INDEX "appearance_workspace_idx" ON "appearance" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "team_workspace_idx" ON "team" USING btree ("workspace_id");