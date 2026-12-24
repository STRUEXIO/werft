CREATE TABLE "former_member" (
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"guest" boolean DEFAULT false NOT NULL,
	"left_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "former_member_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "task_grant" (
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_grant_project_id_user_id_task_id_pk" PRIMARY KEY("project_id","user_id","task_id")
);
--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "guest_only_assigned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "former_member" ADD CONSTRAINT "former_member_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_grant" ADD CONSTRAINT "task_grant_project_id_user_id_project_member_project_id_user_id_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."project_member"("project_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_grant" ADD CONSTRAINT "task_grant_project_id_task_id_task_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."task"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_grant_task_idx" ON "task_grant" USING btree ("task_id");--> statement-breakpoint
-- P21: Aufgabe an bestehenden Inhaltsereignissen nachtragen (Verlauf und Live für Gäste mit Aufgaben-Freigabe)
UPDATE "event" SET "task_id" = ("meta"->>'taskId')::uuid WHERE "scoped" AND "meta" ? 'taskId' AND "meta"->>'taskId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';--> statement-breakpoint
UPDATE "event" SET "task_id" = ("payload"->>'taskId')::uuid WHERE "scoped" AND "task_id" IS NULL AND "type" ~ '^(comment|attachment|checklist)\.' AND "payload"->>'taskId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';--> statement-breakpoint
UPDATE "event" SET "task_id" = "entity_id"::uuid WHERE "scoped" AND "task_id" IS NULL AND "type" LIKE 'task.%' AND "entity_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
