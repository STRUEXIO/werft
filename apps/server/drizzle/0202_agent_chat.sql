CREATE TABLE "agent_chat" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"state" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"deadline" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent" ADD COLUMN "chat_heartbeat" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_chat" ADD CONSTRAINT "agent_chat_agent_id_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_chat" ADD CONSTRAINT "agent_chat_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_chat_thread" ON "agent_chat" USING btree ("agent_id","user_id","created");--> statement-breakpoint
CREATE INDEX "agent_chat_queue" ON "agent_chat" USING btree ("agent_id","state","created");