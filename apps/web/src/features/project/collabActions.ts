import type { DescriptionNode } from '@werft/domain';
import type { CommentDto, TaskDto, FollowDto, CommentProtocol } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ApiError, newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { keys, queryClient } from '../../platform/queries.js';
import { removeComment, upsertComment, upsertTask } from '../../platform/realtime.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';

/**
 * Collaboration writing paths (package P6) via the source basket (ADR 0007): comments appear immediately and
 * survive reloading and radio holes; rejected texts come back to the input field.
 */

const messageOf = (err: unknown) => (err instanceof Error ? err.message : t('task.failed'));
export const commentDraftKey = (taskId: string) => `comment.${taskId}`;

for (const kind of ['comment.create', 'comment.complete']) outbox.register(kind, {
  done: (e, r) => {
    if (kind === 'comment.create') return upsertComment(e.projectId, r as CommentDto);
    const { task, comment } = r as { task: TaskDto; comment: CommentDto };
    upsertComment(e.projectId, comment);
    upsertTask(e.projectId, task);
  },
  fail: (e, err) => {
    const body = (e.body as { body: string }).body;
    const taskId = (e.meta as { taskId: string }).taskId;
    const doc = (e.body as { bodyDoc?: DescriptionNode }).bodyDoc;
    void import('./commentDocuments.js').then(m => m.recoverCommentDraft(commentDraftKey(taskId), body, doc, (e.body as { protocol?: CommentProtocol }).protocol));
    toast(t(kind === 'comment.complete' ? 'comment.completeFailed' : 'comment.failed', { message: messageOf(err) }), { kind: 'error', ms: 8000 });
  },
});

outbox.register('comment.update', {
  done: (e, r) => { const c = r as CommentDto; upsertComment(e.projectId, c); void import('./commentDocuments.js').then(m => m.clearConfirmedCommentDraft(c.id, c.body, c.bodyDoc, c.protocol)); },
  fail: (e, err) => {
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as CommentDto) : null;
    const body = (e.body as { body: string }).body;
    if (current) {
      upsertComment(e.projectId, current);
      toast(t('comment.conflict'), { kind: 'error', ms: 12_000, action: { label: t('sync.keepMine'), run: () => { void import('./commentActions.js').then(m => m.editComment(current, body, (e.body as { bodyDoc?: DescriptionNode }).bodyDoc, (e.body as { protocol?: CommentProtocol }).protocol)); } } });
      return;
    }
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('comment.remove', {
  done: (e) => {
    const m = e.meta as { taskId: string; commentId: string };
    removeComment(e.projectId, m.taskId, m.commentId);
  },
  fail: (_e, err) => {
    if (err instanceof ApiError && err.status === 404) return;
    toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' });
  },
});

outbox.register('comment.restore', { done: (e, r) => upsertComment(e.projectId, r as CommentDto), fail: (_e, err) => void toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' }) });
outbox.register('comment.react', { done: (e, r) => upsertComment(e.projectId, r as CommentDto), fail: (_e, err) => void toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' }) });
outbox.register('task.follow', {
  done: (e, r) => queryClient.setQueryData(keys.follow(e.projectId, (e.meta as { taskId: string }).taskId), r as FollowDto),
  fail: (_e, err) => void toast(t('sync.failed', { message: messageOf(err) }), { kind: 'error' }),
});
outbox.register('notification.read', {
  done: () => void queryClient.invalidateQueries({ queryKey: keys.notifications }),
  fail: () => void queryClient.invalidateQueries({ queryKey: keys.notifications }),
});

export function setFollow(projectId: string, taskId: string, on: boolean) {
  const opId = newOpId();
  queryClient.setQueryData<FollowDto>(keys.follow(projectId, taskId), (old) => (old ? { following: on, count: old.count + (on === old.following ? 0 : on ? 1 : -1) } : old));
  void outbox.enqueue({ opId, kind: 'task.follow', projectId, method: 'PUT', url: `/api/tasks/${taskId}/follow`, body: { opId, on }, meta: { taskId } }).catch(() => {});
}

export function markRead(ids: string[] | 'all') {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'notification.read', projectId: '', method: 'POST', url: '/api/notifications/read', body: ids === 'all' ? { opId, all: true } : { opId, ids } })
    .catch(() => {});
}
