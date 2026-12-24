-- 0.316: one-time cleanup of intake items redacted before 0.297 (ADR 0304) – the delivery receipt kept the original
-- answers – and of notification excerpts that hold the sender's name or address (mail intake).
UPDATE "intake_receipt" SET "payload" = NULL
WHERE "payload" IS NOT NULL AND "item_id" IN (SELECT "id" FROM "intake_item" WHERE "redacted_at" IS NOT NULL);
--> statement-breakpoint
UPDATE "notification" SET "excerpt" = NULL
WHERE "excerpt" IS NOT NULL AND "intake_id" IN (SELECT "id" FROM "intake_item" WHERE "redacted_at" IS NOT NULL);
