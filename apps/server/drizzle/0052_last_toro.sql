CREATE TABLE "project_resource" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"name" text NOT NULL,
	"kind" text DEFAULT 'room' NOT NULL,
	"units" integer DEFAULT 1 NOT NULL,
	"buffer_minutes" integer DEFAULT 0 NOT NULL,
	"note" text,
	"archived" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "project_resource_units" CHECK ("project_resource"."units" >= 1)
);
--> statement-breakpoint
CREATE TABLE "project_shift" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"area_id" uuid,
	"title" text NOT NULL,
	"user_id" text,
	"state" text DEFAULT 'open' NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"location" text,
	"event_id" uuid,
	"instructions" text,
	"material" text,
	"response_note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "project_shift_interval" CHECK ("project_shift"."end_at" > "project_shift"."start_at"),
	CONSTRAINT "project_shift_state" CHECK ("project_shift"."state" in ('open', 'assigned', 'confirmed', 'declined'))
);
--> statement-breakpoint
CREATE TABLE "resource_booking" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"event_id" uuid,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'confirmed' NOT NULL,
	"responsible_id" text,
	"note" text,
	"cancel_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "resource_booking_interval" CHECK ("resource_booking"."end_at" > "resource_booking"."start_at"),
	CONSTRAINT "resource_booking_state" CHECK ("resource_booking"."state" in ('requested', 'confirmed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "shift_id" uuid;--> statement-breakpoint
ALTER TABLE "project_resource" ADD CONSTRAINT "project_resource_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_resource" ADD CONSTRAINT "project_resource_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shift" ADD CONSTRAINT "project_shift_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shift" ADD CONSTRAINT "project_shift_event_id_project_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."project_event"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shift" ADD CONSTRAINT "project_shift_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_shift" ADD CONSTRAINT "project_shift_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_resource_id_project_resource_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."project_resource"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_event_id_project_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."project_event"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_responsible_id_user_id_fk" FOREIGN KEY ("responsible_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_booking" ADD CONSTRAINT "resource_booking_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_resource_project_idx" ON "project_resource" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_shift_project_idx" ON "project_shift" USING btree ("project_id","start_at");--> statement-breakpoint
CREATE INDEX "project_shift_user_idx" ON "project_shift" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "resource_booking_resource_idx" ON "resource_booking" USING btree ("resource_id","start_at");--> statement-breakpoint
CREATE INDEX "resource_booking_event_idx" ON "resource_booking" USING btree ("event_id");