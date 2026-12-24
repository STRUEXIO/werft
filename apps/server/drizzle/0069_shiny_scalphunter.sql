CREATE TABLE "lobby_folder" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_place" (
	"user_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"folder_id" uuid NOT NULL,
	CONSTRAINT "project_place_user_id_project_id_pk" PRIMARY KEY("user_id","project_id")
);
--> statement-breakpoint
ALTER TABLE "lobby_folder" ADD CONSTRAINT "lobby_folder_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_folder" ADD CONSTRAINT "lobby_folder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_folder" ADD CONSTRAINT "lobby_folder_parent_id_lobby_folder_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."lobby_folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_place" ADD CONSTRAINT "project_place_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_place" ADD CONSTRAINT "project_place_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_place" ADD CONSTRAINT "project_place_folder_id_lobby_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."lobby_folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lobby_folder_owner_idx" ON "lobby_folder" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "project_place_folder_idx" ON "project_place" USING btree ("folder_id");