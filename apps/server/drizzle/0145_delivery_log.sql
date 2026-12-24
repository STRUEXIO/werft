CREATE TABLE "delivery_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"channel" text NOT NULL,
	"kind" text NOT NULL,
	"recipient" text NOT NULL,
	"subject" text,
	"workspace_id" uuid,
	"project_id" uuid,
	"actor_id" text,
	"trigger" text DEFAULT 'system' NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "delivery_log_at_idx" ON "delivery_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "delivery_log_workspace_idx" ON "delivery_log" USING btree ("workspace_id","at");--> statement-breakpoint
CREATE INDEX "delivery_log_recipient_idx" ON "delivery_log" USING btree ("recipient","at");