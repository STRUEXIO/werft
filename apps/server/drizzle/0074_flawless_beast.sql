CREATE TABLE "page_ref" (
	"project_id" uuid NOT NULL,
	"from_page_id" uuid NOT NULL,
	"to_page_id" uuid NOT NULL,
	CONSTRAINT "page_ref_from_page_id_to_page_id_pk" PRIMARY KEY("from_page_id","to_page_id")
);
--> statement-breakpoint
ALTER TABLE "doc_page" ADD COLUMN "review_owner_id" text;--> statement-breakpoint
ALTER TABLE "doc_page" ADD COLUMN "reviewed_on" date;--> statement-breakpoint
ALTER TABLE "doc_page" ADD COLUMN "review_due" date;--> statement-breakpoint
ALTER TABLE "page_ref" ADD CONSTRAINT "page_ref_from_page_id_doc_page_id_fk" FOREIGN KEY ("from_page_id") REFERENCES "public"."doc_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_ref_to_idx" ON "page_ref" USING btree ("to_page_id");--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_review_owner_id_user_id_fk" FOREIGN KEY ("review_owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;