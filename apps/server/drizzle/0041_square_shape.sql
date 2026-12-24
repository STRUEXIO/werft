CREATE TABLE "intake_form" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"title" text NOT NULL,
	"intro" text DEFAULT '' NOT NULL,
	"fields" jsonb NOT NULL,
	"confirm" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"token" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"source" text NOT NULL,
	"subject" text NOT NULL,
	"state" text DEFAULT 'new' NOT NULL,
	"assignee_id" text,
	"needs_reply" boolean DEFAULT false NOT NULL,
	"sender_name" text,
	"sender_email" text,
	"form_id" uuid,
	"result" text,
	"receipt" text NOT NULL,
	"created_by" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"body" text NOT NULL,
	"author_id" text,
	"from_name" text,
	"from_email" text,
	"to_email" text,
	"mail_id" text,
	"delivery" text,
	"auto" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_receipt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"item_id" uuid,
	"message_id" uuid,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "intake_id" uuid;--> statement-breakpoint
ALTER TABLE "intake_form" ADD CONSTRAINT "intake_form_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_form" ADD CONSTRAINT "intake_form_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_item" ADD CONSTRAINT "intake_item_assignee_id_user_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_item" ADD CONSTRAINT "intake_item_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_item" ADD CONSTRAINT "intake_item_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_message" ADD CONSTRAINT "intake_message_item_id_intake_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."intake_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_message" ADD CONSTRAINT "intake_message_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_message" ADD CONSTRAINT "intake_message_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_receipt" ADD CONSTRAINT "intake_receipt_item_id_intake_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."intake_item"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_receipt" ADD CONSTRAINT "intake_receipt_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intake_form_token_idx" ON "intake_form" USING btree ("token");--> statement-breakpoint
CREATE INDEX "intake_form_project_idx" ON "intake_form" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "intake_item_project_idx" ON "intake_item" USING btree ("project_id","state","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "intake_item_receipt_idx" ON "intake_item" USING btree ("receipt");--> statement-breakpoint
CREATE INDEX "intake_message_item_idx" ON "intake_message" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "intake_message_mail_idx" ON "intake_message" USING btree ("project_id","mail_id");--> statement-breakpoint
CREATE UNIQUE INDEX "intake_receipt_unique" ON "intake_receipt" USING btree ("project_id","source","external_id");