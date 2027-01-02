import { toast } from './toast.js';
import { api, ApiError } from './api.js';
import { Outbox, type OutboxEntry } from './outbox.js';
import { connectOutbox, hasUnsafe } from './saveStatus.js';
import { keys, queryClient } from './queries.js';
import { realtime } from './realtime.js';
import { storage, tabId } from './storage.js';
import { clearPersisted } from './persist.js';
import { drafts } from './drafts.js';
import type { FileUploadResultDto } from '@werft/contracts';
import { upsertFile } from './realtime.js';

const KEY = 'werft.outbox.v1';
const TABS = 'werft.tabs.v1';

async function send(e: OutboxEntry): Promise<unknown> {
  try {
    if (e.method === 'POST') return await api.post(e.url, e.body);
    if (e.method === 'PATCH') return await api.patch(e.url, e.body);
    if (e.method === 'PUT') return await api.put(e.url, e.body);
    return await api.del(e.url, e.body);
  } catch (err) {
    // Session expired: Check login status; the entry waits until logged back in
    if (err instanceof ApiError && err.status === 401) void queryClient.invalidateQueries({ queryKey: keys.me });
    throw err;
  }
}

/** The starting basket of this tab (see `outbox.ts`) */
export const outbox = new Outbox({
  send,
  load: () => (storage.ok ? (storage.get<OutboxEntry[]>(KEY) ?? []) : undefined),
  save: (l) => storage.ok && storage.set(KEY, l),
  loadTabs: () => storage.get<Record<string, number>>(TABS),
  saveTabs: (t) => void storage.set(TABS, t),
  now: () => Date.now(),
  tab: tabId(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
});
// ADR 0175: Object-related memory status reads open and closed entries with
connectOutbox(outbox);

function refreshRequests() {
  void queryClient.invalidateQueries({ queryKey: ['capacity'] });
}
outbox.register('capacity.task', { done: refreshRequests, fail: refreshRequests });
outbox.register('capacity.request', { done: refreshRequests, fail: refreshRequests });

outbox.register('capacity.draft', {
  done: () => { void queryClient.invalidateQueries({ queryKey: ['capacity'], predicate: q => q.queryKey[2] === 'drafts' }); },
  fail: () => { void queryClient.invalidateQueries({ queryKey: ['capacity'] }); },
});

// Register at startup so project-plan edits also finish after a reload in another tool.
outbox.register('plan.write', {
  done(entry) {
    for (const queryKey of [['p', entry.projectId], ['ws']]) void queryClient.invalidateQueries({ queryKey });
    const key = entry.meta?.draftKey as string | undefined;
    if (key && drafts.get<{ pending?: string }>(key)?.pending === entry.opId) drafts.clear(key);
  },
  fail(entry, error) { void queryClient.invalidateQueries({ queryKey: ['p', entry.projectId] }); toast((error as Error).message, { kind: 'error' }); },
});

// Text files remain sendable even after reloading; content conflicts never automatically overwrite.
outbox.register('file.text', {
  done(entry, result) {
    upsertFile(entry.projectId, (result as FileUploadResultDto).file);
    for (const suffix of ['files', 'filequery', 'fileText']) void queryClient.invalidateQueries({ queryKey: ['p', entry.projectId, suffix] });
    const key = entry.meta?.draftKey as string | undefined;
    if (key && drafts.get<{ pending?: string }>(key)?.pending === entry.opId) drafts.clear(key);
  },
  fail(_entry, error) { toast((error as Error).message, { kind: 'error' }); },
});

// ADR 0306: links in the files (create or change the address – a new version)
outbox.register('file.weblink', {
  done(entry, result) {
    upsertFile(entry.projectId, (result as FileUploadResultDto).file);
    for (const suffix of ['files', 'filequery']) void queryClient.invalidateQueries({ queryKey: ['p', entry.projectId, suffix] });
  },
  fail(_entry, error) { toast((error as Error).message, { kind: 'error' }); },
});

// ADR 0363: link or copy a file from an external storage service
outbox.register('file.external', {
  done(entry, result) {
    upsertFile(entry.projectId, (result as FileUploadResultDto).file);
    for (const suffix of ['files', 'filequery']) void queryClient.invalidateQueries({ queryKey: ['p', entry.projectId, suffix] });
  },
  fail(_entry, error) { toast((error as Error).message, { kind: 'error' }); },
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) outbox.reload();
  });
  window.addEventListener('online', () => outbox.wake());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') outbox.wake();
  });
  outbox.heartbeat();
  setInterval(() => outbox.heartbeat(), 5_000);
  // Only if it cannot be stored permanently: warn before closing with open changes
  window.addEventListener('beforeunload', (e) => {
    // R04: also designs that are only in memory (description with full memory) – warning as a fallback level
    if ((outbox.volatile && outbox.getStatus().pending > 0) || hasUnsafe()) e.preventDefault();
  });
}

// Live connection back: send open changes immediately
realtime.subscribeStatus(() => {
  if (realtime.getStatus() === 'online') outbox.wake();
});

// Also known after reloading: Administrative changes must not be discarded.
outbox.register('settings.save', {
  done() {
    for (const queryKey of [['admin'], ['appearance'], keys.me, keys.config]) void queryClient.invalidateQueries({ queryKey });
  },
  fail(_entry, err) { toast((err as Error).message, { kind: 'error' }); },
});

// Even after a reload: change of tenant may not leave old offline snapshots.
for (const kind of ['project.workspace', 'workspace.purge']) outbox.register(kind, {
  done(entry, result) {
    if (entry.kind === 'workspace.purge') {
      const deleted = result as { workspaceId: string; projectIds: string[] };
      queryClient.removeQueries({ queryKey: ['ws', deleted.workspaceId] });
      for (const id of deleted.projectIds) queryClient.removeQueries({ queryKey: ['p', id] });
    }
    void clearPersisted();
    void queryClient.invalidateQueries();
  },
  fail(_entry, err) { toast((err as Error).message, { kind: 'error' }); },
});
