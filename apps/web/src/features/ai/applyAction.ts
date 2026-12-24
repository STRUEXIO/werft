import type { AiActionDto, AiActionResult, CommentDto, TaskDto } from '@werft/contracts';
import { api, newOpId, newUuid } from '../../platform/api.js';

/** End of an event: start + minutes, rolling over midnight */
export function endOf(day: string, time: string, minutes: number) {
  const [h, m] = time.split(':').map(Number) as [number, number];
  const start = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h, m);
  const end = new Date(start + minutes * 60_000);
  return { endDay: end.toISOString().slice(0, 10), endTime: end.toISOString().slice(11, 16) };
}

/**
 * ADR 0325: take over a suggestion of the AI – through the normal endpoints with the person's own rights (nothing the
 * person could not do by hand), new items linked to the task; then the outcome is recorded at the suggestion.
 */
/** ADR 0328: where suggestions hang – a task comment, a topic reply or a chat message (no anchor to link to) */
export interface ActionTarget {
  projectId: string;
  anchor: { kind: 'task' | 'topic'; id: string } | null;
  settlePath: string;
}
export const commentTarget = (c: CommentDto): ActionTarget => ({ projectId: c.projectId, anchor: { kind: 'task', id: c.taskId }, settlePath: `/api/comments/${c.id}/actions` });

export const applyAction = (c: CommentDto, a: AiActionDto) => applyActionTo(commentTarget(c), a);

export async function applyActionTo(target: ActionTarget, a: AiActionDto): Promise<unknown> {
  const { projectId, anchor } = target;
  const taskId = anchor?.kind === 'task' ? anchor.id : '';
  const link = async (to: { kind: string; id: string }) => {
    if (anchor) await api.put(`/api/projects/${projectId}/links`, { opId: newOpId(), from: anchor, to, on: true });
  };
  const people = a.assigneeId ? { assigneeIds: [a.assigneeId] } : {};
  const due = a.due ? { dueDate: a.due } : {};
  let result: AiActionResult[] = [];
  if (a.type === 'subtask') {
    const t = await api.post<TaskDto>(`/api/projects/${projectId}/tasks`, { opId: newOpId(), title: a.title, parentId: taskId, ...due, ...people });
    result = [{ kind: 'task', id: t.id, title: t.title }];
  } else if (a.type === 'task') {
    const current = taskId ? await api.get<TaskDto>(`/api/tasks/${taskId}`) : null;
    const t = await api.post<TaskDto>(`/api/projects/${projectId}/tasks`, { opId: newOpId(), title: a.title, ...(current?.listId ? { listId: current.listId } : {}), ...due, ...people });
    await link({ kind: 'task', id: t.id });
    result = [{ kind: 'task', id: t.id, title: t.title }];
  } else if (a.type === 'checklist') {
    for (const text of a.items ?? []) await api.post(`/api/tasks/${taskId}/checklist`, { opId: newOpId(), text });
  } else if (a.type === 'event') {
    const id = newUuid();
    const when = a.time ? { allDay: false, startDay: a.day, startTime: a.time, ...endOf(a.day!, a.time, a.minutes ?? 60) } : { allDay: true, startDay: a.day };
    await api.post(`/api/projects/${projectId}/events`, { opId: newOpId(), id, title: a.title, when });
    await link({ kind: 'event', id });
    result = [{ kind: 'event', id, title: a.title ?? '' }];
  } else if (a.type === 'note') {
    const id = newUuid();
    await api.post(`/api/projects/${projectId}/pages`, { opId: newOpId(), id, title: a.title, text: a.text });
    await link({ kind: 'page', id });
    result = [{ kind: 'page', id, title: a.title ?? '' }];
  } else if (a.type === 'link' && a.ref) {
    await link({ kind: a.ref.hit.kind, id: a.ref.hit.id });
    result = [{ kind: a.ref.hit.kind, id: a.ref.hit.id, title: a.ref.hit.title }];
  } else if (a.type === 'due') {
    const current = await api.get<TaskDto>(`/api/tasks/${taskId}`);
    await api.patch(`/api/tasks/${taskId}`, { opId: newOpId(), expectedVersion: current.version, patch: { dueDate: a.due } });
  } else if (a.type === 'assign' && a.assigneeId) {
    await api.patch(`/api/tasks/${taskId}/assignees`, { opId: newOpId(), add: [a.assigneeId], remove: [] });
  }
  return settleAt(target, a, 'done', result);
}

export const settleAt = (target: ActionTarget, a: AiActionDto, state: 'done' | 'dismissed', result?: AiActionResult[]) =>
  api.patch<unknown>(`${target.settlePath}/${a.id}`, { opId: newOpId(), state, ...(result?.length ? { result } : {}) });
export const settle = (c: CommentDto, a: AiActionDto, state: 'done' | 'dismissed', result?: AiActionResult[]) => settleAt(commentTarget(c), a, state, result);
