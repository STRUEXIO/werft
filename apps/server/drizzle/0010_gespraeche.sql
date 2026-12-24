CREATE TABLE "talk_message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"body" text NOT NULL,
	"mentions" text[] DEFAULT '{}' NOT NULL,
	"author_id" text,
	"task_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "talk_post" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"body" text NOT NULL,
	"mentions" text[] DEFAULT '{}' NOT NULL,
	"author_id" text,
	"task_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "talk_reaction" (
	"target_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "talk_reaction_target_id_user_id_emoji_pk" PRIMARY KEY("target_id","user_id","emoji")
);
--> statement-breakpoint
CREATE TABLE "talk_setting" (
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"level" text DEFAULT 'all' NOT NULL,
	"chat_read_at" timestamp with time zone,
	CONSTRAINT "talk_setting_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "talk_topic" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"mentions" text[] DEFAULT '{}' NOT NULL,
	"author_id" text,
	"reply_count" integer DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_author_id" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"task_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "talk_topic_read" (
	"topic_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"read_at" timestamp with time zone NOT NULL,
	CONSTRAINT "talk_topic_read_topic_id_user_id_pk" PRIMARY KEY("topic_id","user_id")
);
--> statement-breakpoint
CREATE INDEX "talk_message_chat_idx" ON "talk_message" USING btree ("project_id","created_at","id");
--> statement-breakpoint
CREATE INDEX "talk_post_topic_idx" ON "talk_post" USING btree ("topic_id","created_at");
--> statement-breakpoint
CREATE INDEX "talk_topic_project_idx" ON "talk_topic" USING btree ("project_id","id");
--> statement-breakpoint
CREATE INDEX "talk_topic_list_idx" ON "talk_topic" USING btree ("project_id","last_activity_at");
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "topic_id" uuid;
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "message_id" uuid;
--> statement-breakpoint
ALTER TABLE "talk_message" ADD CONSTRAINT "talk_message_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_message" ADD CONSTRAINT "talk_message_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_post" ADD CONSTRAINT "talk_post_topic_id_talk_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."talk_topic"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_post" ADD CONSTRAINT "talk_post_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_post" ADD CONSTRAINT "talk_post_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_reaction" ADD CONSTRAINT "talk_reaction_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_reaction" ADD CONSTRAINT "talk_reaction_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_setting" ADD CONSTRAINT "talk_setting_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_setting" ADD CONSTRAINT "talk_setting_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD CONSTRAINT "talk_topic_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD CONSTRAINT "talk_topic_last_author_id_user_id_fk" FOREIGN KEY ("last_author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD CONSTRAINT "talk_topic_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic" ADD CONSTRAINT "talk_topic_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic_read" ADD CONSTRAINT "talk_topic_read_topic_id_talk_topic_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."talk_topic"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "talk_topic_read" ADD CONSTRAINT "talk_topic_read_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
