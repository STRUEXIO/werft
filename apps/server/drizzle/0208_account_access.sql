ALTER TABLE "session" ADD COLUMN "login_provider" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "login_blocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "automation_run" ADD COLUMN "missing_assignment" jsonb;--> statement-breakpoint
-- Serialize credential issuance with a concurrent instance block, including pending sign-ins.
CREATE FUNCTION werft_guard_login() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT login_blocked FROM "user" WHERE id = NEW.user_id FOR SHARE) THEN
    RAISE EXCEPTION 'Account unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER session_guard BEFORE INSERT ON "session" FOR EACH ROW EXECUTE FUNCTION werft_guard_login();
--> statement-breakpoint
CREATE TRIGGER api_guard BEFORE INSERT ON api_token FOR EACH ROW EXECUTE FUNCTION werft_guard_login();
--> statement-breakpoint
CREATE TRIGGER dav_guard BEFORE INSERT ON caldav_access FOR EACH ROW EXECUTE FUNCTION werft_guard_login();
