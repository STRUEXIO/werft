import { t } from '../i18n/index.js';
import { ApiError, newOpId } from './api.js';
import type { OutboxEntry } from './outbox.js';
import { outbox } from './sync.js';
import { toast } from './toast.js';

/**
 * ADR 0112: Derivative work (task from event, task, topic, note, file, decision, goal) arises only in the area
 * of its occasion`no_safe_list`, we offer the creation – never silently “general”. `unsafe_target`: the
 * selected list is more open than the occasion `true` back when the error is handled.
 */
export function safeListHandled(err: unknown, retry: () => void): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.code === 'no_safe_list') {
    toast(t('derive.noSafeList'), { kind: 'error', ms: 15000, action: { label: t('derive.createList'), run: retry } });
    return true;
  }
  if (err.code === 'unsafe_target') {
    toast(t('derive.unsafeTarget'), { kind: 'error' });
    return true;
  }
  return false;
}

/** Resend the initial basket entry – with new opId and “Create list in the area” (or on the following order) */
export function resendWithSafeList(e: OutboxEntry, place: 'body' | 'followUp' = 'body') {
  const opId = newOpId();
  const body = e.body as Record<string, unknown>;
  const next = place === 'followUp' ? { ...body, opId, followUp: { ...(body.followUp as object), safeList: true } } : { ...body, opId, safeList: true };
  void outbox.enqueue({ opId, kind: e.kind, projectId: e.projectId, method: e.method, url: e.url, body: next, ...(e.overlay ? { overlay: e.overlay } : {}) }).catch(() => {});
}
