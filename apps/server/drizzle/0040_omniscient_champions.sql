ALTER TABLE "project_member" ADD COLUMN "scope_created" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "scope_material" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- ADR 0063: Preserve access to self-created tasks for existing guests restricted to assigned tasks.
UPDATE "project_member" SET "scope_created" = true WHERE "guest_only_assigned" = true;
