CREATE TABLE "scim_group" (
	"team_id" uuid PRIMARY KEY NOT NULL,
	"external_id" text
);
--> statement-breakpoint
ALTER TABLE "scim_token" ADD COLUMN "groups" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scim_group" ADD CONSTRAINT "scim_group_team_id_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team"("id") ON DELETE cascade ON UPDATE no action;