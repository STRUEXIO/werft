CREATE TABLE "intake_attachment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_channel" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text DEFAULT 'mail' NOT NULL,
	"area_id" uuid,
	"token" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_quarantine" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mail_id" text NOT NULL,
	"from_address" text,
	"to_addresses" text,
	"subject" text,
	"reason" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "intake_attachment" ADD CONSTRAINT "intake_attachment_item_id_intake_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."intake_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_attachment" ADD CONSTRAINT "intake_attachment_message_id_intake_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."intake_message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_attachment" ADD CONSTRAINT "intake_attachment_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_channel" ADD CONSTRAINT "intake_channel_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_channel" ADD CONSTRAINT "intake_channel_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intake_attachment_message_idx" ON "intake_attachment" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "intake_channel_token_idx" ON "intake_channel" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "intake_channel_project_idx" ON "intake_channel" USING btree ("project_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "intake_quarantine_mail_idx" ON "intake_quarantine" USING btree ("mail_id","reason");