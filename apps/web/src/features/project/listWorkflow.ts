import type { CustomFieldDto, TaskListDto, TaskStatusDto } from '@werft/contracts';

export function listStatuses(statuses: TaskStatusDto[], list?: TaskListDto) {
  return statuses.filter(s => (s.listId ?? null) === (list?.ownWorkflow ? list.id : null));
}

export function listFields(fields: CustomFieldDto[], listId: string) {
  return fields.filter(f => !f.listIds || f.listIds.includes(listId));
}
