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
    // Sitzung abgelaufen: Anmeldestatus prüfen; der Eintrag wartet, bis wieder angemeldet ist
    if (err instanceof ApiError && err.status === 401) void queryClient.invalidateQueries({ queryKey: keys.me });
    throw err;
  }
}

/** Der Ausgangskorb dieses Tabs (siehe `outbox.ts`) */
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
// ADR 0175: objektbezogener Speicherstatus liest offene und abgeschlossene Einträge mit
connectOutbox(outbox);

// Register at startup so project-plan edits also finish after a reload in another tool.
outbox.register('plan.write', {
  done(entry) {
    for (const queryKey of [['p', entry.projectId], ['ws']]) void queryClient.invalidateQueries({ queryKey });
    const key = entry.meta?.draftKey as string | undefined;
    if (key && drafts.get<{ pending?: string }>(key)?.pending === entry.opId) drafts.clear(key);
  },
  fail(entry, error) { void queryClient.invalidateQueries({ queryKey: ['p', entry.projectId] }); toast((error as Error).message, { kind: 'error' }); },
});

// Textdateien bleiben auch nach Neuladen sendbar; Inhaltskonflikte niemals automatisch überschreiben.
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
  // Nur wenn nicht dauerhaft gespeichert werden kann: vor dem Schließen mit offenen Änderungen warnen
  window.addEventListener('beforeunload', (e) => {
    // R04: auch Entwürfe, die nur im Arbeitsspeicher liegen (Beschreibung bei vollem Speicher) – Warnung als Rückfallebene
    if ((outbox.volatile && outbox.getStatus().pending > 0) || hasUnsafe()) e.preventDefault();
  });
}

// Live-Verbindung wieder da: offene Änderungen sofort senden
realtime.subscribeStatus(() => {
  if (realtime.getStatus() === 'online') outbox.wake();
});

// Auch nach Neuladen bekannt: Verwaltungsänderungen dürfen nicht verworfen werden.
outbox.register('settings.save', {
  done() {
    for (const queryKey of [['admin'], ['appearance'], keys.me, keys.config]) void queryClient.invalidateQueries({ queryKey });
  },
  fail(_entry, err) { toast((err as Error).message, { kind: 'error' }); },
});

// Auch nach einem Neuladen: Mandantenwechsel dürfen keine alten Offline-Schnappschüsse hinterlassen.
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
