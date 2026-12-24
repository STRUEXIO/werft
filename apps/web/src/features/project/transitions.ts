import { useQuery } from '@tanstack/react-query';
import type { CustomFieldDto, StatusRuleDto, TaskTransitionsDto, TransitionProblemDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';

/**
 * ADR 0170 (W3): Conditions for changing status in the browser – only display before the change. Checking is
 * always done on the server when writing (fresh state); rejected change is explained by the initial basket
 * (`transition_blocked`).
 */
export const useStatusRules = (projectId: string, enabled = true) =>
  useQuery({ queryKey: ['p', projectId, 'statusRules'], queryFn: () => api.get<{ items: StatusRuleDto[] }>(`/api/projects/${projectId}/status-rules`), staleTime: 60_000, enabled });

export function useTransitions(projectId: string, taskId: string, enabled: boolean) {
  const rules = useStatusRules(projectId, enabled);
  const any = (rules.data?.items.length ?? 0) > 0;
  return useQuery({ queryKey: ['p', projectId, 'transitions', taskId], queryFn: () => api.get<TaskTransitionsDto>(`/api/tasks/${taskId}/transitions`), enabled: enabled && any, staleTime: 5_000 });
}

/** Without hidden titles or numbers: open predecessors that you do not see are only called “preparatory work open” */
export function problemText(p: TransitionProblemDto, fields: CustomFieldDto[]): string {
  if (p.kind === 'broken') return t('rules.broken');
  if (p.kind === 'field') return t('rules.missingField', { name: fieldLabel(p.ref, fields) });
  // W-R04: Approval available, but obsolete – or missing for the selected reference
  if (p.kind === 'approval') return t(p.stale ? 'rules.missing.approvalStale' : `rules.missing.approval.${(p.ref ?? 'task') as 'task'}`);
  return t(`rules.missing.${p.kind}` as 'rules.missing.assignee');
}

export function fieldLabel(ref: string | null, fields: CustomFieldDto[]): string {
  if (ref === 'dueDate') return t('rules.field.dueDate');
  if (ref === 'description') return t('rules.field.description');
  if (ref === 'priority') return t('rules.field.priority');
  return fields.find((f) => f.id === ref)?.name ?? t('rules.field.unknown');
}
