CREATE TABLE "file_preview" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"storage_key" text,
	"pages" integer,
	"sheets" jsonb,
	"converter" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_preview" ADD CONSTRAINT "file_preview_version_id_file_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."file_version"("id") ON DELETE cascade ON UPDATE no action;