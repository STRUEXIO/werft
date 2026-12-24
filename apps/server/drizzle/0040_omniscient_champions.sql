ALTER TABLE "project_member" ADD COLUMN "scope_created" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "scope_material" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- ADR 0063: Bestandsgäste mit „nur zugewiesene“ sahen auch selbst angelegte Aufgaben – Verhalten bleibt
UPDATE "project_member" SET "scope_created" = true WHERE "guest_only_assigned" = true;
