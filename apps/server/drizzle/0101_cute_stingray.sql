CREATE TABLE "notify_defaults" (
	"id" text PRIMARY KEY NOT NULL,
	"rules" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "target_path" text;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "inbox" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "instant_mail_queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notify_pref" ADD COLUMN "overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Bestehende persönliche Kanalwahl bleibt erhalten; neue Konten erben die Vorgaben.
UPDATE notify_pref p SET overrides = (
  SELECT jsonb_object_agg(kind, jsonb_build_object('push', p.push = 'all' OR (p.push = 'important' AND kind IN ('mention','assigned','reminder','emergency','approval','changes','decision','shift')))
    || CASE WHEN p.digest = 'off' THEN '{"email":"off"}'::jsonb ELSE '{}'::jsonb END)
  FROM unnest(ARRAY['mention','comment','assigned','completed','emergency','topic','reply','reminder','unblocked','approval','approved','changes','intake','intake_assigned','automation','decision','decided','shift','event']) AS kind
) || CASE WHEN p.push = 'off' THEN '{"member_joined":{"push":false}}'::jsonb ELSE '{}'::jsonb END;
