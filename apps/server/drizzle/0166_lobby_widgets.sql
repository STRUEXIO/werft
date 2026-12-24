CREATE TABLE "lobby_greeting" (
	"user_id" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lang" text NOT NULL,
	"day" date NOT NULL,
	"text" text NOT NULL,
	"ai" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lobby_greeting_user_id_workspace_id_lang_pk" PRIMARY KEY("user_id","workspace_id","lang")
);
--> statement-breakpoint
CREATE TABLE "lobby_layout" (
	"user_id" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"layout" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lobby_layout_user_id_workspace_id_pk" PRIMARY KEY("user_id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "lobby_greeting" ADD CONSTRAINT "lobby_greeting_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_greeting" ADD CONSTRAINT "lobby_greeting_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_layout" ADD CONSTRAINT "lobby_layout_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_layout" ADD CONSTRAINT "lobby_layout_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;