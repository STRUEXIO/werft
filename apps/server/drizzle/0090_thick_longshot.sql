ALTER TABLE "project_member" DROP CONSTRAINT "project_member_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task" DROP CONSTRAINT "task_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_list" DROP CONSTRAINT "task_list_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "task_status" DROP CONSTRAINT "task_status_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "comment" DROP CONSTRAINT "comment_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "attachment" DROP CONSTRAINT "attachment_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "label" DROP CONSTRAINT "label_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "emergency_access" DROP CONSTRAINT "emergency_access_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_tag" DROP CONSTRAINT "file_tag_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "file_view" DROP CONSTRAINT "file_view_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "folder" DROP CONSTRAINT "folder_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "doc_page" DROP CONSTRAINT "doc_page_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "talk_decision" DROP CONSTRAINT "talk_decision_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "talk_message" DROP CONSTRAINT "talk_message_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "talk_post" DROP CONSTRAINT "talk_post_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "talk_result" DROP CONSTRAINT "talk_result_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "talk_topic" DROP CONSTRAINT "talk_topic_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "area" DROP CONSTRAINT "area_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "custom_field" DROP CONSTRAINT "custom_field_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "share_link" DROP CONSTRAINT "share_link_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_link" DROP CONSTRAINT "project_link_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "saved_view" DROP CONSTRAINT "saved_view_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_pin" DROP CONSTRAINT "project_pin_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "content_link" DROP CONSTRAINT "content_link_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "link_role" DROP CONSTRAINT "link_role_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "approval" DROP CONSTRAINT "approval_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "approval_run" DROP CONSTRAINT "approval_run_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "form_pending" DROP CONSTRAINT "form_pending_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_attachment" DROP CONSTRAINT "intake_attachment_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_channel" DROP CONSTRAINT "intake_channel_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_form" DROP CONSTRAINT "intake_form_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_item" DROP CONSTRAINT "intake_item_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_message" DROP CONSTRAINT "intake_message_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_receipt" DROP CONSTRAINT "intake_receipt_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "intake_upload" DROP CONSTRAINT "intake_upload_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_event" DROP CONSTRAINT "project_event_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "decision_request" DROP CONSTRAINT "decision_request_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_contact" DROP CONSTRAINT "project_contact_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "budget_line" DROP CONSTRAINT "budget_line_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_resource" DROP CONSTRAINT "project_resource_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_shift" DROP CONSTRAINT "project_shift_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_goal" DROP CONSTRAINT "project_goal_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_risk" DROP CONSTRAINT "project_risk_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "time_entry" DROP CONSTRAINT "time_entry_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "time_rate" DROP CONSTRAINT "time_rate_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "time_report" DROP CONSTRAINT "time_report_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_baseline" DROP CONSTRAINT "project_baseline_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_webhook" DROP CONSTRAINT "project_webhook_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "automation_rule" DROP CONSTRAINT "automation_rule_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "automation_run" DROP CONSTRAINT "automation_run_workspace_id_project_id_project_workspace_id_id_fk";
--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_list" ADD CONSTRAINT "task_list_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "task_status" ADD CONSTRAINT "task_status_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "attachment" ADD CONSTRAINT "attachment_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "label" ADD CONSTRAINT "label_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "emergency_access" ADD CONSTRAINT "emergency_access_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file_tag" ADD CONSTRAINT "file_tag_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file_view" ADD CONSTRAINT "file_view_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "folder" ADD CONSTRAINT "folder_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "doc_page" ADD CONSTRAINT "doc_page_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "talk_decision" ADD CONSTRAINT "talk_decision_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "talk_message" ADD CONSTRAINT "talk_message_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "talk_post" ADD CONSTRAINT "talk_post_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "talk_result" ADD CONSTRAINT "talk_result_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "talk_topic" ADD CONSTRAINT "talk_topic_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "area" ADD CONSTRAINT "area_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "custom_field" ADD CONSTRAINT "custom_field_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_link" ADD CONSTRAINT "project_link_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_pin" ADD CONSTRAINT "project_pin_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "content_link" ADD CONSTRAINT "content_link_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "link_role" ADD CONSTRAINT "link_role_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "approval_run" ADD CONSTRAINT "approval_run_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "form_pending" ADD CONSTRAINT "form_pending_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_attachment" ADD CONSTRAINT "intake_attachment_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_channel" ADD CONSTRAINT "intake_channel_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_form" ADD CONSTRAINT "intake_form_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_item" ADD CONSTRAINT "intake_item_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_message" ADD CONSTRAINT "intake_message_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_receipt" ADD CONSTRAINT "intake_receipt_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "intake_upload" ADD CONSTRAINT "intake_upload_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_event" ADD CONSTRAINT "project_event_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "decision_request" ADD CONSTRAINT "decision_request_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_contact" ADD CONSTRAINT "project_contact_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "budget_line" ADD CONSTRAINT "budget_line_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_resource" ADD CONSTRAINT "project_resource_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_shift" ADD CONSTRAINT "project_shift_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_goal" ADD CONSTRAINT "project_goal_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_risk" ADD CONSTRAINT "project_risk_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "time_entry" ADD CONSTRAINT "time_entry_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "time_rate" ADD CONSTRAINT "time_rate_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "time_report" ADD CONSTRAINT "time_report_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_baseline" ADD CONSTRAINT "project_baseline_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "project_webhook" ADD CONSTRAINT "project_webhook_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD CONSTRAINT "automation_rule_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "automation_run" ADD CONSTRAINT "automation_run_workspace_id_project_id_project_workspace_id_id_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."project"("workspace_id","id") ON DELETE cascade ON UPDATE cascade;