import { useSyncExternalStore } from 'react';
import { ApiError } from './api.js';
import { t, type MessageKey } from '../i18n/index.js';
import type { Outbox, OutboxEntry } from './outbox.js';

/**
 * Briefing “Sidebars” S3 (ADR 0175): object-related memory status. no second memory engine - the technical
 * paths remain (outgoing basket, serialsaver, direct calls with confirmation)`task:<id>`, `file:<id>`,
 * `page:<id>` ... and process and summarizes it for the head. * Rules: - "Saved" only if nothing is left open
 * for the content and at least one own change has been confirmed. - Errors / conflicts remain until they are
 * fixed (re-tried, successfully re-stored) or deliberately hidden - a later success message of a other Process
 * does not obscure it. - Priority: Conflict/Error > Pending transfer/offline > saves > saved > unchanged. -
 * Professional actions (send comment, approval, booking, upload) do not log in here as "stored".
 */
/** `waiting`: design permanently on the device, transmission later (own way, e.g. SerialSaver offline) */
/** `dirty`: Entry changed, but no storage operation planned yet (R01: "Change open", never "Stored") */
export type OpState = 'dirty' | 'saving' | 'waiting' | 'saved' | 'failed' | 'conflict';
export interface SaveOp {
  /** Process within the content, e.g. `title`, `description`, `fields` – same ID replaces the old state */
  id: string;
  label: string;
  state: OpState;
  reason?: string;
  retry?: () => void;
  /**
   * R04: is the input permanently on the device (draft/outgoing basket)? `false` = only in memory – then never
   * agree to "locally secured", but "Do not secured · leave open" and offer copying.
   */
  durable?: boolean;
  /** Text to copy as long as it is nowhere permanently */
  copy?: () => string;
  /** Deliberately discard the draft (e.g., reset Saver to server status) – separate from “hide” */
  discard?: () => void;
  /** Message hidden; an unsecured draft still remains protected (warning, global warning) */
  hidden?: boolean;
  /**
   * R03: Send attempt. A response smaller than the last attempt of the same operation is ignored - an old
   * response never confirms a newer change and never erases its error.
   */
  gen?: number;
  at: number;
}
export type Aggregate = 'idle' | 'dirty' | 'saving' | 'saved' | 'pending' | 'offline' | 'local-only' | 'failed' | 'conflict';
export interface ContentStatus {
  state: Aggregate;
  /** Unresolved errors/conflicts (for the status detail) */
  problems: SaveOp[];
  /** open operations (outgoing basket + continuous) */
  open: number;
  /** R04: Inputs that are only in memory (provide for copying) */
  unsafe: SaveOp[];
}

type Listener = () => void;
const ops = new Map<string, Map<string, SaveOp>>();
const confirmed = new Set<string>();
/** Recently launched generation per content + operation (R03) */
const gens = new Map<string, number>();
let trackGen = 0;
/** Project per content – for “Open task” from the global note after closing */
const projectOf = new Map<string, string>();
let problemCache: { key: string; projectId: string | null; labels: string[]; ops: SaveOp[] }[] | null = null;
const listeners = new Set<Listener>();
let box: Outbox | null = null;
let cache = new Map<string, ContentStatus>();
const emit = () => {
  cache = new Map();
  problemCache = null;
  listeners.forEach((l) => l());
};

/** Processes that have their own feedback as an explicit act (A12) */
const EXPLICIT = /^(comment|approval|attachment|talk|time|budget)/;

const LABELS: Record<string, MessageKey> = {
  title: 'save.f.title',
  description: 'save.f.description',
  statusId: 'save.f.status',
  completed: 'save.f.completed',
  completedAt: 'save.f.completed',
  dueDate: 'save.f.dueDate',
  startDate: 'save.f.startDate',
  priority: 'save.f.priority',
  repeat: 'save.f.repeat',
  milestone: 'save.f.milestone',
  accent: 'save.f.accent',
  cover: 'save.f.cover',
  boardPosition: 'save.f.boardPosition',
};
const KIND_LABEL: Record<string, MessageKey> = {
  'task.assignees': 'save.k.assignees',
  'task.labels': 'save.k.labels',
  'task.fields': 'save.k.fields',
  'task.dependencies': 'save.k.dependencies',
  'task.move': 'save.k.move',
  'task.board': 'save.f.boardPosition',
  'task.pin': 'save.k.pin',
  'detail.check': 'save.k.checklist',
};
const label = (k: string) => (LABELS[k] ? t(LABELS[k]!) : k);

/** What is the content of an entry in the starting basket? */
export function contentOf(e: Pick<OutboxEntry, 'kind' | 'url' | 'overlay' | 'meta'> & { body?: unknown }): string | null {
  if (EXPLICIT.test(e.kind)) return null;
  // Linking is part of the content on which it was placed (check 0.167.1: Coverage beyond tasks)
  if (e.kind === 'link.set') {
    const from = (e.body as { from?: { kind?: string; id?: string } } | undefined)?.from;
    return from?.kind && from.id ? `${from.kind}:${from.id}` : null;
  }
  const o = e.overlay as Record<string, unknown> | undefined;
  if (o) {
    if (typeof o.taskId === 'string') return `task:${o.taskId}`;
    const item = o.item as { taskId?: string } | undefined;
    if (item?.taskId) return `task:${item.taskId}`;
    if (typeof o.fileId === 'string' && o.type === 'filePatch') return `file:${o.fileId}`;
    if (typeof o.pageId === 'string' && o.type === 'pagePatch') return `page:${o.pageId}`;
  }
  const m = /^\/api\/(tasks|files|pages|events|people|decisions)\/([0-9a-f-]{36})(?:\/|$|\?)/.exec(e.url);
  if (m && !/\/(comments|attachments|reactions)/.test(e.url)) return `${{ tasks: 'task', files: 'file', pages: 'page', events: 'event', people: 'contact', decisions: 'decision' }[m[1]!]}:${m[2]}`;
  const meta = e.meta as { taskId?: string; base?: { id?: string } } | undefined;
  if (meta?.taskId) return `task:${meta.taskId}`;
  return null;
}

/** Task ID and labeling of an entry (per field so that a later success of another field does not obscure anything) */
export function opOf(e: Pick<OutboxEntry, 'kind' | 'body' | 'overlay'>): { id: string; label: string } {
  const patch = (e.body as { patch?: Record<string, unknown> } | undefined)?.patch;
  if (patch && Object.keys(patch).length) {
    const keys = Object.keys(patch).sort();
    return { id: `${e.kind}:${keys.join(',')}`, label: keys.map(label).join(', ') };
  }
  const fields = (e.overlay as { fields?: Record<string, unknown> } | undefined)?.fields;
  if (e.kind === 'task.update' && fields) {
    const keys = Object.keys(fields).sort();
    return { id: `${e.kind}:${keys.join(',')}`, label: keys.map(label).join(', ') };
  }
  return { id: e.kind, label: KIND_LABEL[e.kind] ? t(KIND_LABEL[e.kind]!) : t(e.kind.startsWith('check') || e.kind.startsWith('detail') ? 'save.k.checklist' : 'save.k.change') };
}

function reasonOf(err: unknown): { state: OpState; reason: string } {
  if (err instanceof ApiError && err.code === 'version_conflict') return { state: 'conflict', reason: t('save.reason.conflict') };
  if (err instanceof ApiError && (err.status === 403 || err.status === 404)) return { state: 'conflict', reason: t(err.status === 403 ? 'save.reason.forbidden' : 'save.reason.gone') };
  return { state: 'failed', reason: err instanceof Error ? err.message : t('error.unknown') };
}

/** Set task (direct paths, SerialSaver). `saved` removes an open/failed task of the same ID. */
export function setOp(key: string, op: Omit<SaveOp, 'at'>, projectId?: string) {
  if (op.gen !== undefined) {
    const g = `${key}\u0000${op.id}`;
    if (op.gen < (gens.get(g) ?? -Infinity)) return; // Delayed response of an older attempt
    gens.set(g, op.gen);
  }
  if (projectId) projectOf.set(key, projectId);
  const m = ops.get(key) ?? new Map<string, SaveOp>();
  if (op.state === 'saved') {
    m.delete(op.id);
    confirmed.add(key);
  } else m.set(op.id, { ...op, at: Date.now() });
  if (m.size) ops.set(key, m);
  else ops.delete(key);
  emit();
}

/**
 * ‘Hide’ (check 0.167.2, point 1): only dazzles the message If the input is nowhere permanent, the entry
 * remains as an unsecured draft – with warning on leaving and in the global note.
 */
export function hideOp(key: string, id: string) {
  const op = ops.get(key)?.get(id);
  if (!op) return;
  if (op.durable === false) {
    ops.get(key)!.set(id, { ...op, hidden: true });
    emit();
  } else dismissOp(key, id);
}

/** Design consciously discard: own action, never side effect of “hides” */
export function discardOp(key: string, id: string) {
  ops.get(key)?.get(id)?.discard?.();
  dismissOp(key, id);
}

/** Resolve without confirmation (internally, e.g., return title to the confirmed value, R01) */
export function dismissOp(key: string, id: string) {
  const m = ops.get(key);
  if (!m?.has(id)) return;
  m.delete(id);
  if (!m.size) ops.delete(key);
  emit();
}

/** Track direct memory call – only the server response confirmed */
export function track<T>(key: string, id: string, label: string, p: Promise<T>, opts: { retry?: () => void; projectId?: string } = {}): Promise<T> {
  const gen = ++trackGen;
  setOp(key, { id, label, state: 'saving', gen }, opts.projectId);
  p.then(
    () => setOp(key, { id, label, state: 'saved', gen }),
    (err) => setOp(key, { id, label, ...reasonOf(err), retry: opts.retry, gen }),
  );
  return p;
}

/** Connecting the starting basket: counting open entries, recording results per process */
export function connectOutbox(o: Outbox) {
  if (box === o) return;
  box = o;
  let user = o.getUser();
  o.subscribe(() => {
    // Changed/Exited Account: Do not accept another person’s confirmation or error message
    if (o.getUser() !== user) {
      user = o.getUser();
      ops.clear();
      confirmed.clear();
      gens.clear();
    }
    emit();
  });
  o.observe((e, ok, err) => {
    const key = contentOf(e);
    if (!key) return;
    const { id, label } = opOf(e);
    // Generation = time of entry: a later response to an older entry does not conceal anything new
    if (ok) setOp(key, { id, label, state: 'saved', gen: e.createdAt }, e.projectId);
    else setOp(key, { id, label, ...reasonOf(err), gen: e.createdAt }, e.projectId);
  });
}

/** Logging out/other account: not accepting anything from before */
export function resetSaveStatus() {
  ops.clear();
  confirmed.clear();
  gens.clear();
  emit();
}

export function statusOf(key: string): ContentStatus {
  const hit = cache.get(key);
  if (hit) return hit;
  const mine = [...(ops.get(key)?.values() ?? [])];
  const problems = mine.filter((x) => (x.state === 'failed' || x.state === 'conflict') && !x.hidden).sort((a, b) => a.at - b.at);
  const queued = box ? box.entries().filter((e) => contentOf(e) === key) : [];
  const saving = mine.filter((x) => x.state === 'saving').length;
  const waitingOps = mine.filter((x) => x.state === 'waiting').length;
  const dirty = mine.filter((x) => x.state === 'dirty').length;
  // R04: open input that is nowhere permanently located – never report “locally secured”
  const unsafeOps = mine.filter((x) => x.durable === false);
  const unsafe = unsafeOps.length > 0;
  const status = box?.getStatus();
  let state: Aggregate;
  if (problems.some((x) => x.state === 'conflict')) state = 'conflict';
  else if (problems.length) state = 'failed';
  else if (unsafe) state = 'local-only';
  else if (waitingOps) state = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'pending';
  else if (queued.length && status?.waiting) state = typeof navigator !== 'undefined' && navigator.onLine === false ? (box?.volatile ? 'local-only' : 'offline') : 'pending';
  else if (queued.length && box?.volatile) state = 'local-only';
  else if (dirty) state = 'dirty';
  else if (queued.length || saving) state = 'saving';
  else state = confirmed.has(key) ? 'saved' : 'idle';
  const out = { state, problems, open: queued.length + saving + waitingOps + dirty, unsafe: unsafeOps };
  cache.set(key, out);
  return out;
}

const subscribe = (l: Listener) => {
  listeners.add(l);
  const on = () => emit();
  window.addEventListener('online', on);
  window.addEventListener('offline', on);
  return () => {
    listeners.delete(l);
    window.removeEventListener('online', on);
    window.removeEventListener('offline', on);
  };
};

export function useContentStatus(key: string | null): ContentStatus {
  return useSyncExternalStore(subscribe, () => (key ? statusOf(key) : IDLE));
}
const IDLE: ContentStatus = { state: 'idle', problems: [], open: 0, unsafe: [] };

/** All content with unresolved issues (global note after closing, A09) */
export function problemList() {
  if (problemCache) return problemCache;
  // Point 2: unsecured designs (waiting offline, only in memory, hidden errors) remain accessible
  problemCache = [...ops.entries()]
    .map(([key, m]) => {
      const list = [...m.values()].filter((x) => ((x.state === 'failed' || x.state === 'conflict') && !x.hidden) || x.durable === false);
      return { key, projectId: projectOf.get(key) ?? null, labels: list.map((x) => x.label), ops: list };
    })
    .filter((x) => x.labels.length);
  return problemCache;
}
export const useProblems = () => useSyncExternalStore(subscribe, problemList);

/** R04: Are there any inputs that are only in memory? (warning when leaving the page) */
export function hasUnsafe(): boolean {
  for (const m of ops.values()) for (const op of m.values()) if (op.durable === false) return true;
  return false;
}
