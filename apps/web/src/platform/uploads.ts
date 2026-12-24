import { useSyncExternalStore } from 'react';
import type { AttachmentDto } from '@werft/contracts';
import { t } from '../i18n/index.js';
import { newOpId } from './api.js';
import { upsertAttachment } from './realtime.js';

/**
 * Hochladen von Anhängen (Paket P6). Dateien laufen nicht über den Ausgangskorb (zu groß für localStorage), sondern
 * direkt mit Fortschritt; „Erneut versuchen“ nutzt DIESELBE opId – eine verlorene Antwort erzeugt keinen doppelten
 * Anhang. Ohne Verbindung bleibt die Datei als „fehlgeschlagen“ mit Wiederholen-Knopf stehen (nur in diesem Tab).
 */
export interface UploadItem {
  key: string;
  projectId: string;
  taskId: string;
  file: File;
  opId: string;
  percent: number;
  state: 'uploading' | 'failed';
  error?: string;
}

let items: UploadItem[] = [];
const completed = new Map<string, (attachment: AttachmentDto) => void>();
// Die Datei liegt bis zur Bestätigung nur in diesem Tab, auch nach dem Schließen des Anlegefensters.
if (typeof window !== 'undefined') window.addEventListener('beforeunload', e => {
  if (items.length) { e.preventDefault(); e.returnValue = ''; }
});
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const set = (key: string, patch: Partial<UploadItem> | null) => {
  items = patch === null ? items.filter((x) => x.key !== key) : items.map((x) => (x.key === key ? { ...x, ...patch } : x));
  emit();
};

function send(item: UploadItem) {
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/tasks/${item.taskId}/attachments?opId=${item.opId}`);
  xhr.setRequestHeader('x-werft-upload', '1');
  xhr.setRequestHeader('x-file-name', encodeURIComponent(item.file.name));
  xhr.setRequestHeader('content-type', item.file.type || 'application/octet-stream');
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) set(item.key, { percent: Math.round((e.loaded / e.total) * 100) });
  };
  xhr.onload = () => {
    let body: unknown = null;
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      /* kein JSON */
    }
    if (xhr.status === 200 || xhr.status === 201) {
      upsertAttachment(item.projectId, body as AttachmentDto);
      const callback = completed.get(item.key);
      completed.delete(item.key);
      set(item.key, null);
      callback?.(body as AttachmentDto);
    } else {
      set(item.key, { state: 'failed', error: (body as { message?: string } | null)?.message ?? `Fehler ${xhr.status}` });
    }
  };
  xhr.onerror = () => set(item.key, { state: 'failed', error: t('attach.offline') });
  xhr.send(item.file);
}

export function upload(projectId: string, taskId: string, files: Iterable<File>, onComplete?: (attachment: AttachmentDto) => void) {
  for (const file of files) {
    const item: UploadItem = { key: newOpId(), projectId, taskId, file, opId: newOpId(), percent: 0, state: 'uploading' };
    if (onComplete) completed.set(item.key, onComplete);
    items = [...items, item];
    emit();
    send(item);
  }
}

export function retry(key: string) {
  const item = items.find((x) => x.key === key);
  if (!item) return;
  set(key, { state: 'uploading', percent: 0, error: undefined });
  send({ ...item });
}

export function dismiss(key: string) {
  completed.delete(key);
  set(key, null);
}

export function useUploads(taskId: string): UploadItem[] {
  const all = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => items,
  );
  return all.filter((x) => x.taskId === taskId);
}
