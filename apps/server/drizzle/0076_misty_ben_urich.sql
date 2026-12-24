CREATE TABLE "budget_allocation" (
	"project_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"cents" bigint NOT NULL,
	"note" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_allocation_line_id_task_id_pk" PRIMARY KEY("line_id","task_id")
);
--> statement-breakpoint
CREATE TABLE "time_cost" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"minutes" integer NOT NULL,
	"cents" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "time_rate" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" text,
	"cents" integer NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "budget_allocation" ADD CONSTRAINT "budget_allocation_line_id_budget_line_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."budget_line"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_allocation" ADD CONSTRAINT "budget_allocation_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_cost" ADD CONSTRAINT "time_cost_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_rate" ADD CONSTRAINT "time_rate_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_rate" ADD CONSTRAINT "time_rate_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_rate" ADD CONSTRAINT "time_rate_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "budget_allocation_task_idx" ON "budget_allocation" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "time_cost_project_idx" ON "time_cost" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "time_rate_project_idx" ON "time_rate" USING btree ("project_id","user_id");