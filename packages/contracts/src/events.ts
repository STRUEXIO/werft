/**
 * Events are a permanent protocol for synchronization (guideline, page 8) Each event belongs to exactly one
 * stream (in German)`scope`The order number `seq` is strictly monotone within the stream and corresponds to the
 * commit order, content that not every person in the stream is allowed to see never belongs in `payload`.
 */
export type ScopeType = 'workspace' | 'project';

export interface Scope {
  type: ScopeType;
  id: string;
}

export const EVENT_TYPES = [
  'plan.library.changed',
  'settings.changed',
  'profile.changed',
  'workspace.updated',
  'workspace.deleted',
  'member.changed',
  'member.removed',
  'invitation.changed',
  'project.updated',
  'project.member.changed',
  'project.member.removed',
  'project.invitation.changed',
  'list.changed',
  'list.removed',
  'list.merged',
  'status.changed',
  'status.rule.changed',
  'board.ordered',
  'status.cleared',
  'status.removed',
  'task.changed',
  'task.removed',
  'comment.changed',
  'comment.removed',
  'attachment.changed',
  'attachment.removed',
  'section.changed',
  'section.removed',
  'label.changed',
  'label.removed',
  'field.changed',
  /** P25: Shared saved view changed/removed (payload only ID) */
  'view.changed',
  // 0.152 (ADR 0154): Tags/views of filing changed (invalidation only)
  'tags.changed',
  'view.removed',
  'field.removed',
  'share.changed',
  'checklist.changed',
  'checklist.removed',
  'file.changed',
  'file.removed',
  'folder.changed',
  'folder.removed',
  'page.changed',
  'page.removed',
  'page.comment.changed',
  'page.comment.removed',
  'journal.changed',
  /** ADR 0220 */
  'journal.comment.changed',
  'talk.topic.changed',
  'talk.topic.removed',
  'talk.post.changed',
  'talk.post.removed',
  'talk.message.changed',
  'talk.message.removed',
  'area.changed',
  'area.removed',
  /** P15: Visibility, teams or area allocation changed – clients reload the project status */
  'access.changed',
  /** Audit F07: Page, file or topic stapled/solved to the overview (payload: child, targetId, on) */
  'page.pinned',
  'file.pinned',
  'talk.pinned',
  /** Audit F10: Set/resolved link – an event with its area at each end (payload: child, id) */
  'link.changed',
  /** Audit 0.36 Stage C: Requested, decided or withdrawn (Payload: ApprovalDto; Content area) */
  'approval.changed',
  // ADR 0086: Approval procedure (run over stages)
  'approval.run.changed',
  'file.comment.changed',
  // ADR 0064: Project entrance (never delivered to guests)
  'intake.changed',
  'event.changed',
  'event.removed',
  // ADR 0077: Decision Requests
  'decision.changed',
  // ADR 0339: Minutes on site
  'inspection.changed',
  'inspection.removed',
  // ADR 0342: Schedules (Minute Direction)
  'runsheet.changed',
  'runsheet.removed',
  'floorplan.changed',
  'floorplan.removed',
  // ADR 0347: Material and rental lists (data of the operational planning)
  'material.changed',
  'material.removed',
  // ADR 0080: People and logins (payload only identifiers – data loads who is allowed to see them)
  'people.changed',
  // ADR 0082: Budget (never to guests; payload with amounts only for editors of the area)
  'budget.changed',
  // ADR 0083: Resources/Bookings and Assignments (Editors only; Helpers load their own assignments specifically)
  'resource.changed',
  'shift.changed',
  // ADR 0084: Goals & Risks (never to guests)
  'goal.changed',
  'poll.changed',
  'risk.changed',
  // ADR 0085: Time – payload only identifiers, never in progress (times are personal)
  'time.changed',
  /** F11 (ADR 0289): effort of a task changed */
  'task.effort',
  /** F10 (ADR 0293): Jira links of a task changed */
  'task.agents',
  'task.jira',
  'intake.form.changed',
  // ADR 0066: Rules Run (only lead/members with "Edit")
  'automation.run',
  'automation.changed',
  // ADR 0125: Trash (work group power, identifier only – lobby reloads)
  'project.trashed',
  'project.purged',
  'project.workspace.changed',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface EventDto {
  scope: Scope;
  seq: number;
  type: EventType;
  entityId: string | null;
  opId: string | null;
  actorId: string | null;
  /** Only data that all subscribers of the stream are allowed to see */
  payload: unknown;
  createdAt: string;
}

export function scopeKey(s: Scope): string {
  return `${s.type}:${s.id}`;
}
