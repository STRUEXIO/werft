import '../../i18n/deLazy.js';
import type { FileCommentDto, FileDto, FileUploadResultDto, FolderDto, PublicConfigDto } from '@werft/contracts';
import { useSyncExternalStore } from 'react';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { patchLive, upsertFile, upsertFolder } from '../../platform/realtime.js';
import { outbox } from '../../platform/sync.js';
import { toast } from '../../platform/toast.js';
import { resendWithSafeList, safeListHandled } from '../../platform/derive.js';

/**
 * Write paths of the filing (package P11). Rename, move, delete and folder run over the starting basket
 * (offline, overlay, repetition with the same opId). Upload runs directly with progress as with attachments –
 * files are too large for the starting basket; “Try again” uses the same opId (no double).
 */

const failed = (err: unknown) => {
  if (err instanceof ApiError && err.status === 404) return;
  toast(t('sync.failed', { message: err instanceof Error ? err.message : t('task.failed') }), { kind: 'error' });
};
const reload = (pid: string) => {
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
};

/** Intents (name, location) to update and resend in the event of version conflict (maximum three times) */
function rebaseOr<T extends { version: number }>(onDone: (pid: string, x: T) => void) {
  return {
    done: (e: { projectId: string }, r: unknown) => onDone(e.projectId, r as T),
    fail: (e: { projectId: string; body: unknown; meta?: Record<string, unknown> }, err: unknown) => {
      const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as T) : null;
      const n = ((e.meta ?? {}) as { rebases?: number }).rebases ?? 0;
      if (current && n < 3) return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { rebases: n + 1 } };
      reload(e.projectId);
      failed(err);
    },
  };
}

outbox.register('file.update', rebaseOr<FileDto>(upsertFile));
outbox.register('folder.update', rebaseOr<FolderDto>(upsertFolder));
outbox.register('file.trash', { done: (e, r) => upsertFile(e.projectId, r as FileDto), fail: (e, err) => (reload(e.projectId), failed(err)) });
outbox.register('file.link', { done: (e, r) => upsertFile(e.projectId, r as FileDto), fail: (e, err) => (reload(e.projectId), failed(err)) });
outbox.register('folder.create', { done: (e, r) => upsertFolder(e.projectId, r as FolderDto), fail: (e, err) => (reload(e.projectId), failed(err)) });
outbox.register('folder.dissolve', { done: (e) => reload(e.projectId), fail: (e, err) => (reload(e.projectId), failed(err)) });

export function renameFile(f: FileDto, name: string) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'file.update', projectId: f.projectId, method: 'PATCH', url: `/api/files/${f.id}`, body: { opId, expectedVersion: f.version, patch: { name } }, overlay: { type: 'filePatch', fileId: f.id, fields: { name } } })
    .catch(() => {});
}


/** Into the Trash – with “Undo” (as long as not sent: take back, otherwise restore) */
export function trashFile(f: FileDto) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'file.trash', projectId: f.projectId, method: 'DELETE', url: `/api/files/${f.id}`, body: { opId }, overlay: { type: 'fileRemove', fileId: f.id } })
    .catch(() => {});
  toast(t('files.trashed', { name: f.name }), {
    action: {
      label: t('common.undo'),
      run: () => {
        if (!outbox.cancel(opId)) restoreFile(f);
      },
    },
  });
}

export function restoreFile(f: FileDto) {
  const opId = newOpId();
  void outbox.enqueue({ opId, kind: 'file.trash', projectId: f.projectId, method: 'POST', url: `/api/files/${f.id}/restore`, body: { opId } }).catch(() => {});
}

export function linkFile(f: FileDto, taskId: string, on: boolean) {
  const opId = newOpId();
  const taskIds = on ? [...new Set([...f.taskIds, taskId])] : f.taskIds.filter((x) => x !== taskId);
  void outbox
    .enqueue({ opId, kind: 'file.link', projectId: f.projectId, method: 'PUT', url: `/api/files/${f.id}/links`, body: { opId, taskId, on }, overlay: { type: 'filePatch', fileId: f.id, fields: { taskIds } } })
    .catch(() => {});
}

export function restoreVersion(f: FileDto, versionId: string, number: number) {
  const opId = newOpId();
  void outbox.enqueue({ opId, kind: 'file.update', projectId: f.projectId, method: 'POST', url: `/api/files/${f.id}/versions/${versionId}/restore`, body: { opId } }).catch(() => {});
  toast(t('files.versionRestored', { n: number }));
}

export function createFolder(projectId: string, name: string, parentId: string | null, areaId: string | null = null) {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'folder.create',
      projectId,
      method: 'POST',
      url: `/api/projects/${projectId}/folders`,
      body: { opId, name, parentId, ...(areaId ? { areaId } : {}) },
      overlay: { type: 'folderCreate', folder: { id: `tmp-${opId}`, parentId, name, areaId, version: 0 } },
    })
    .catch(() => {});
}

/**
 * ADR 0228: Create folders and wait for the real ID (e.g. to load right into them).Runs over the starting
 * basket like `createFolder` – the overlay shows the folder immediately.
 */
export function createFolderNow(projectId: string, name: string, parentId: string | null, areaId: string | null): Promise<FolderDto> {
  const opId = newOpId();
  return outbox.enqueue<FolderDto>({
    opId,
    kind: 'folder.create',
    projectId,
    method: 'POST',
    url: `/api/projects/${projectId}/folders`,
    body: { opId, name, parentId, ...(areaId ? { areaId } : {}) },
    overlay: { type: 'folderCreate', folder: { id: `tmp-${opId}`, parentId, name, areaId, version: 0 } },
  });
}

export function renameFolder(projectId: string, f: FolderDto, name: string) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'folder.update', projectId, method: 'PATCH', url: `/api/folders/${f.id}`, body: { opId, expectedVersion: f.version, patch: { name } }, overlay: { type: 'folderPatch', folderId: f.id, fields: { name } } })
    .catch(() => {});
}


/** Resolution: Content moves up one level (return, nothing is deleted) */
export function dissolveFolder(projectId: string, f: FolderDto) {
  const opId = newOpId();
  void outbox.enqueue({ opId, kind: 'folder.dissolve', projectId, method: 'DELETE', url: `/api/folders/${f.id}`, body: { opId } }).catch(() => {});
  toast(t('files.folderDissolved', { name: f.name }));
}

/* ---------- Uploading with progress ---------- */

export interface FileUpload {
  key: string;
  projectId: string;
  folderId: string | null;
  /** new version of a specific file */
  fileId?: string;
  /** Briefing AF21: expressly chosen by the same name – new version or own file */
  same?: 'version' | 'new';
  /** Name of destination folder (for feedback) */
  folderName?: string;
  file: File;
  opId: string;
  percent: number;
  /** `ask`: same name in the folder – waiting for the choice of the person */
  state: 'queued' | 'uploading' | 'failed' | 'ask';
  error?: string;
  existing?: FileDto;
}

let uploads: FileUpload[] = [];
// A common queue also across folder and project changes.
const activeUploads = new Set<string>();
const MAX_UPLOADS = 3;
const listeners = new Set<() => void>();
const set = (key: string, patch: Partial<FileUpload> | null) => {
  uploads = patch === null ? uploads.filter((x) => x.key !== key) : uploads.map((x) => (x.key === key ? { ...x, ...patch } : x));
  listeners.forEach((l) => l());
};

function drainUploads() {
  while (activeUploads.size < MAX_UPLOADS) {
    const u = uploads.find(x => x.state === 'queued');
    if (!u) return;
    // An earlier upload may have created the same name.
    const existing = u.fileId || u.same ? undefined : existingNamed(u.projectId, u.folderId, u.file.name);
    if (existing) { set(u.key, { state: 'ask', existing }); continue; }
    activeUploads.add(u.key);
    set(u.key, { state: 'uploading' });
    try { send(u); }
    catch (err) {
      activeUploads.delete(u.key);
      set(u.key, { state: 'failed', error: err instanceof Error ? err.message : t('attach.offline') });
    }
  }
}

function send(u: FileUpload) {
  const xhr = new XMLHttpRequest();
  // Each final state frees up exactly one place; errors do not block the remaining files.
  let finished = false;
  const finish = (action: () => void) => {
    if (finished) return;
    finished = true;
    try { action(); }
    finally { activeUploads.delete(u.key); drainUploads(); }
  };
  const url = u.fileId
    ? `/api/files/${u.fileId}/versions?opId=${u.opId}`
    : `/api/projects/${u.projectId}/files?opId=${u.opId}${u.folderId ? `&folder=${u.folderId}` : ''}${u.same ? `&same=${u.same}` : ''}`;
  xhr.open('POST', url);
  xhr.setRequestHeader('x-werft-upload', '1');
  xhr.setRequestHeader('x-file-name', encodeURIComponent(u.file.name));
  xhr.setRequestHeader('content-type', u.file.type || 'application/octet-stream');
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) set(u.key, { percent: Math.round((e.loaded / e.total) * 100) });
  };
  xhr.onload = () => finish(() => {
    let body: unknown = null;
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      /* No JSON */
    }
    if (xhr.status === 200 || xhr.status === 201) {
      const r = body as FileUploadResultDto;
      upsertFile(u.projectId, r.file);
      // AF21: understandably complete – which version, and that the previous one remains or where the file came from
      if (r.newVersion) toast(t('files.newVersion', { name: r.file.name, n: r.file.versionNumber, prev: r.file.versionNumber - 1 }));
      else toast(t('files.added', { name: r.file.name, folder: u.folderName ?? t('tools.files') }));
      set(u.key, null);
    } else if (xhr.status === 409 && (body as { code?: string } | null)?.code === 'same_name') {
      // Someone was faster (or the folder wasn’t loaded): not quietly replace, but ask
      set(u.key, { state: 'ask', existing: (body as { current?: FileDto }).current, opId: newOpId() });
    } else set(u.key, { state: 'failed', error: (body as { message?: string } | null)?.message ?? `Fehler ${xhr.status}` });
  });
  xhr.onerror = xhr.onabort = xhr.ontimeout = () => finish(() => set(u.key, { state: 'failed', error: t('attach.offline') }));
  xhr.send(u.file);
}

/** File of the same name in the (loaded) destination folder – without large/small, like the server */
function existingNamed(projectId: string, folderId: string | null, name: string): FileDto | undefined {
  const n = name.toLowerCase();
  return queryClient.getQueryData<{ files: FileDto[] }>(keys.files(projectId, folderId))?.files.find((f) => f.name.toLowerCase() === n && !f.id.startsWith('tmp-'));
}

/**
 * Upload. `fileId` = new version of exactly this file (conscious way: "Upload new version", drop on a
 * file).Otherwise, if there is already a file of the same name in the folder, it is only asked (AF21).
 */
export function uploadFiles(projectId: string, folderId: string | null, list: Iterable<File>, fileId?: string, opts: { folderName?: string } = {}) {
  for (const file of list) {
    const existing = fileId ? undefined : existingNamed(projectId, folderId, file.name);
    const u: FileUpload = { key: newOpId(), projectId, folderId, fileId, file, opId: newOpId(), percent: 0, state: existing ? 'ask' : 'queued', existing, folderName: opts.folderName };
    // 0.154 (ADR 0156): check early – the same effective limit that the server enforces (it still counts itself)
    const limit = (queryClient.getQueryData(keys.config) as PublicConfigDto | undefined)?.maxUploadBytes;
    if (limit && file.size > limit) {
      uploads = [...uploads, { ...u, state: 'failed', error: t('files.tooLarge', { mb: Math.round(limit / 1024 / 1024) }) }];
      listeners.forEach((l) => l());
      continue;
    }
    uploads = [...uploads, u];
    listeners.forEach((l) => l());
  }
  drainUploads();
}

/** Answer to “already exists”: new version, own file or nothing */
export function answerUpload(key: string, choice: 'version' | 'new' | 'cancel') {
  const u = uploads.find((x) => x.key === key);
  if (!u || u.state !== 'ask') return;
  if (choice === 'cancel') return set(key, null);
  const next = { ...u, same: choice, state: 'queued' as const, percent: 0, existing: undefined };
  set(key, next);
  drainUploads();
}

export function retryUpload(key: string) {
  const u = uploads.find((x) => x.key === key);
  if (!u || u.state !== 'failed') return;
  set(key, { state: 'queued', percent: 0, error: undefined });
  drainUploads();
}

export const dismissUpload = (key: string) => {
  if (activeUploads.has(key)) return;
  set(key, null);
};

export function useFileUploads(projectId: string): FileUpload[] {
  const all = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => uploads,
  );
  return all.filter((x) => x.projectId === projectId);
}

/** Find file in cache (preview of divisible link, Trash) */
export function findCachedFile(projectId: string, fileId: string): FileDto | undefined {
  for (const [, d] of queryClient.getQueriesData<{ files: FileDto[] }>({ queryKey: ['p', projectId, 'files'] })) {
    const f = d?.files.find((x) => x.id === fileId);
    if (f) return f;
  }
  return queryClient.getQueryData<{ items: FileDto[] }>(keys.fileTrash(projectId))?.items.find((x) => x.id === fileId);
}

/* ---------- Project Island W08: Feedback to files ---------- */

const reloadComments = (pid: string, fileId: string) => {
  void queryClient.invalidateQueries({ queryKey: keys.fileComments(pid, fileId) });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
};
const fileIdOf = (url: string) => url.split('/')[3] ?? '';

/** Receive the server status of the feedback (release-conscious); reload counter in the storage */
export function upsertFileComment(pid: string, c: FileCommentDto) {
  queryClient.setQueryData<{ items: FileCommentDto[] }>(keys.fileComments(pid, c.fileId), (old) => {
    if (!old) return old;
    const cur = old.items.find((x) => x.id === c.id);
    if (cur && cur.version > c.version) return old;
    return { items: cur ? old.items.map((x) => (x.id === c.id ? c : x)) : [...old.items, c] };
  });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'files'] });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'filequery'] });
}

outbox.register('file.comment', {
  done: (e, r) => upsertFileComment(e.projectId, r as FileCommentDto),
  fail: (e, err) => {
    // Clarification/text: in the event of conflict, update and resend (maximum three times)
    const current = err instanceof ApiError && err.code === 'version_conflict' ? (err.body.current as FileCommentDto) : null;
    const n = ((e.meta ?? {}) as { rebases?: number }).rebases ?? 0;
    if (current && n < 3 && !current.deleted) return { opId: newOpId(), body: { ...(e.body as object), expectedVersion: current.version }, meta: { rebases: n + 1 } };
    reloadComments(e.projectId, fileIdOf(e.url));
    failed(err);
  },
});
outbox.register('file.comment.remove', {
  done: (e) => reloadComments(e.projectId, fileIdOf(e.url)),
  fail: (e, err) => (reloadComments(e.projectId, fileIdOf(e.url)), failed(err)),
});
outbox.register('file.task', {
  done: (e, result) => {
    reload(e.projectId);
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'links'] });
    toast(t('fileComments.taskCreated', { title: (result as { title: string }).title }));
  },
  fail: (e, err) => { if (!safeListHandled(err, () => resendWithSafeList(e))) failed(err); },
});

outbox.register('file.comment.task', {
  done: (e, r) => {
    const x = r as { task: { id: string; title: string }; comment: FileCommentDto };
    upsertFileComment(e.projectId, x.comment);
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'links'] });
    // ADR 0215: Reloading the Response in the Thread
    if ((e.body as { reply?: boolean }).reply) reloadComments(e.projectId, fileIdOf(e.url));
    toast(t('fileComments.taskCreated', { title: x.task.title }));
  },
  fail: (e, err) => (reloadComments(e.projectId, fileIdOf(e.url)), void (safeListHandled(err, () => resendWithSafeList(e)) || failed(err))),
});

export function addFileComment(f: FileDto, meId: string, body: string, opts: { parent?: FileCommentDto; version?: { id: string; number: number }; anchor?: FileCommentDto['anchor'] }) {
  const opId = newOpId();
  const id = newUuid();
  const version = opts.parent ? { id: opts.parent.versionId, number: opts.parent.versionNumber } : (opts.version ?? { id: null, number: f.versionNumber });
  const comment: FileCommentDto = {
    id,
    fileId: f.id,
    versionId: version.id,
    versionNumber: version.number,
    parentId: opts.parent?.id ?? null,
    authorId: meId,
    body,
    anchor: opts.parent ? null : (opts.anchor ?? null),
    state: 'open',
    resolvedBy: null,
    resolvedAt: null,
    task: null,
    createdAt: new Date().toISOString(),
    editedAt: null,
    deleted: false,
    version: 0,
  };
  void outbox
    .enqueue({
      opId,
      kind: 'file.comment',
      projectId: f.projectId,
      method: 'POST',
      url: `/api/files/${f.id}/comments`,
      body: { opId, id, body, ...(opts.parent ? { parentId: opts.parent.id } : {}), ...(!opts.parent && opts.version ? { versionId: opts.version.id } : {}), ...(!opts.parent && opts.anchor ? { anchor: opts.anchor } : {}) },
      overlay: { type: 'fileComment', comment },
    })
    .catch(() => {});
  return comment;
}

export function patchFileComment(projectId: string, c: FileCommentDto, meId: string, patch: { body?: string; state?: 'open' | 'resolved' }) {
  const opId = newOpId();
  const fields: Partial<FileCommentDto> = {
    ...(patch.body !== undefined ? { body: patch.body, editedAt: new Date().toISOString() } : {}),
    ...(patch.state ? (patch.state === 'resolved' ? { state: 'resolved' as const, resolvedBy: meId, resolvedAt: new Date().toISOString() } : { state: 'open' as const, resolvedBy: null, resolvedAt: null }) : {}),
  };
  void outbox
    .enqueue({
      opId,
      kind: 'file.comment',
      projectId,
      method: 'PATCH',
      url: `/api/files/${c.fileId}/comments/${c.id}`,
      body: { opId, expectedVersion: c.version, patch },
      overlay: { type: 'fileCommentPatch', fileId: c.fileId, commentId: c.id, fields },
    })
    .catch(() => {});
}

export function removeFileComment(projectId: string, c: FileCommentDto) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'file.comment.remove', projectId, method: 'DELETE', url: `/api/files/${c.fileId}/comments/${c.id}`, body: { opId }, overlay: { type: 'fileCommentRemove', fileId: c.fileId, commentId: c.id } })
    .catch(() => {});
}

// F02: Assignment to an existing task – not silently overwrite in the event of conflict, but reload and report
outbox.register('file.comment.assign', {
  done: (e, r) => {
    upsertFileComment(e.projectId, r as FileCommentDto);
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'links'] });
    void queryClient.invalidateQueries({ queryKey: ['p', e.projectId, 'taskfeedback'] });
  },
  fail: (e, err) => (reloadComments(e.projectId, fileIdOf(e.url)), failed(err)),
});

/** F02: Assign feedback to an existing task (`task` = zero solves the task) */
export function assignFileCommentTask(projectId: string, c: FileCommentDto, task: { id: string; title: string; done: boolean } | null) {
  const opId = newOpId();
  void outbox
    .enqueue({
      opId,
      kind: 'file.comment.assign',
      projectId,
      method: 'PUT',
      url: `/api/files/${c.fileId}/comments/${c.id}/task`,
      body: { opId, expectedVersion: c.version, taskId: task?.id ?? null },
      overlay: { type: 'fileCommentPatch', fileId: c.fileId, commentId: c.id, fields: { task } },
    })
    .catch(() => {});
  if (task) toast(t('fileComments.assigned', { title: task.title }));
}

export function fileCommentToTask(projectId: string, c: FileCommentDto, title: string, listId?: string, extra: { quote?: string; reply?: boolean } = {}) {
  const opId = newOpId();
  void outbox
    .enqueue({ opId, kind: 'file.comment.task', projectId, method: 'POST', url: `/api/files/${c.fileId}/comments/${c.id}/task`, body: { opId, title, ...(listId ? { listId } : {}), ...extra } })
    .catch(() => {});
}

/** W08: open = read for me (personally, without starting basket – if it is lost offline, only “new” remains) */
export function markFileSeen(f: FileDto) {
  if (f.unread) {
    for (const [key, old] of queryClient.getQueriesData<{ files: FileDto[] }>({ queryKey: ['p', f.projectId, 'files'] })) {
      if (old?.files?.some((x) => x.id === f.id && x.unread)) patchLive<{ files: FileDto[] }>(key, (o) => (o ? { ...o, files: o.files.map((x) => (x.id === f.id ? { ...x, unread: false } : x)) } : o));
    }
  }
  void api.put(`/api/files/${f.id}/seen`, {}).catch(() => {});
}
