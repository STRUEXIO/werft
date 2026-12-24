CREATE TABLE "sign_in_code" (
	"hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"redirect" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saml_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "identity_provider" ADD COLUMN "protocol" text DEFAULT 'oidc' NOT NULL;--> statement-breakpoint
ALTER TABLE "identity_provider" ADD COLUMN "sso_url" text;--> statement-breakpoint
ALTER TABLE "identity_provider" ADD COLUMN "certificate" text;--> statement-breakpoint
CREATE INDEX "saml_cache_expires_idx" ON "saml_cache" USING btree ("expires_at");