import type { DescriptionNode } from '@werft/domain';
import type { CommentDto, CommentProtocol, TaskDto } from '@werft/contracts';
import { queryClient, keys } from '../../platform/queries.js';
import { upsertTask } from '../../platform/realtime.js';
import { resendWithSafeList, safeListHandled } from '../../platform/derive.js';
import { ApiError } from '../../platform/api.js';
import { t } from '../../i18n/index.js';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import './collabActions.js';

export function addComment(projectId: string, taskId: string, authorId: string, body: string, bodyDoc?: DescriptionNode, protocol?: CommentProtocol, completionVersion?: number | null) {
  const opId = newOpId();
  const now = new Date().toISOString();
  const temp: CommentDto = { id: `tmp-${opId}`, projectId, taskId, authorId, body, protocol, bodyDoc: bodyDoc ?? null, reactions: [], createdAt: now, editedAt: null, version: 0 };
  void outbox
    .enqueue({
      opId, kind: completionVersion == null ? 'comment.create' : 'comment.complete', projectId, method: 'POST',
      url: `/api/tasks/${taskId}/comments${completionVersion == null ? '' : '/complete'}`,
      body: { opId, body, protocol, ...(bodyDoc ? { bodyDoc } : {}), ...(completionVersion == null ? {} : { expectedVersion: completionVersion }) },
      overlay: { type: 'comment', comment: temp }, meta: { taskId },
    })
    .catch(() => {});
}

export function editComment(c: CommentDto, body: string, bodyDoc?: DescriptionNode, protocol?: CommentProtocol) {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'comment.update',
      projectId: c.projectId,
      method: 'PATCH',
      url: `/api/comments/${c.id}`,
      body: { opId, expectedVersion: c.version, body, protocol, bodyDoc: bodyDoc ?? null },
      overlay: { type: 'commentPatch', taskId: c.taskId, commentId: c.id, fields: { body, protocol, bodyDoc: bodyDoc ?? null, editedAt: new Date().toISOString() } },
    })
    .catch(() => {});
}

export function deleteComment(c: CommentDto) {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'comment.remove',
      projectId: c.projectId,
      method: 'DELETE',
      url: `/api/comments/${c.id}`,
      body: { opId },
      overlay: { type: 'commentRemove', taskId: c.taskId, commentId: c.id },
      meta: { taskId: c.taskId, commentId: c.id },
    })
    .catch(() => {});
  toast(t('comment.deleted'), {
    action: {
      label: t('common.undo'),
      run: () => {
        if (outbox.cancel(opId)) return;
        const restoreOp = newOpId();
        void outbox
          .enqueue({ opId: restoreOp, kind: 'comment.restore', projectId: c.projectId, method: 'POST', url: `/api/comments/${c.id}/restore`, body: { opId: restoreOp }, overlay: { type: 'comment', comment: c } })
          .catch(() => {});
      },
    },
  });
}

/** Switch reaction – instantly visible, saved as delta */
export function toggleReaction(c: CommentDto, emoji: string, userId: string) {
  const has = c.reactions.some((r) => r.emoji === emoji && r.userIds.includes(userId));
  const reactions = has
    ? c.reactions.map((r) => (r.emoji === emoji ? { ...r, userIds: r.userIds.filter((u) => u !== userId) } : r)).filter((r) => r.userIds.length)
    : c.reactions.some((r) => r.emoji === emoji)
      ? c.reactions.map((r) => (r.emoji === emoji ? { ...r, userIds: [...r.userIds, userId] } : r))
      : [...c.reactions, { emoji, userIds: [userId] }];
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'comment.react',
      projectId: c.projectId,
      method: 'POST',
      url: `/api/comments/${c.id}/reactions`,
      body: { opId, emoji, on: !has },
      overlay: { type: 'commentPatch', taskId: c.taskId, commentId: c.id, fields: { reactions } },
    })
    .catch(() => {});
}

/** ADR 0215: Task from comment – starting basket; link and note in the course are created on the server */
outbox.register('comment.task', {
  done: (e, r) => {
    const x = r as { task: TaskDto; reply: CommentDto | null };
    upsertTask(e.projectId, x.task);
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'links'] });
    const taskId = (e.meta as { taskId?: string } | undefined)?.taskId;
    if (x.reply && taskId) void queryClient.invalidateQueries({ queryKey: keys.comments(e.projectId, taskId) });
    toast(t('ctask.created', { title: x.task.title }));
  },
  fail: (e, err) => void (safeListHandled(err, () => resendWithSafeList(e)) || toast(err instanceof ApiError ? err.message : t('task.failed'), { kind: 'error' })),
});

export function commentToTask(c: CommentDto, input: { title: string; quote?: string; mode: 'task' | 'subtask'; listId?: string; reply: boolean }) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'comment.task', projectId: c.projectId, method: 'POST', url: `/api/comments/${c.id}/task`, body: { opId, ...input }, meta: { taskId: c.taskId } })
    .catch(() => {});
}
