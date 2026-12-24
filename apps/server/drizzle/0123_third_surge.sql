ALTER TABLE "plan_module_release" ADD COLUMN "withdrawn" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_module_release" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;