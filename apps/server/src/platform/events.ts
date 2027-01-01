import { automationScope } from './automationScope.js';
import { and, asc, eq, gt, sql as dsql } from 'drizzle-orm';
import type { EventDto, EventType, Scope } from '@werft/contracts';
import { db, schema, sql, type Tx } from './db/index.js';

export interface EmitInput {
  scope: Scope;
  workspaceId: string;
  type: EventType;
  actorId?: string | null;
  opId?: string | null;
  entityId?: string | null;
  /** Only data that all subscribers of the stream are allowed to see */
  payload?: unknown;
  /** History: what has changed (only events with `meta` appear in the history) */
  meta?: Record<string, unknown> | null;
  /**
   * Access area (P15): Content area (zero = “general”). Content event obligation – delivered and shown in the
   * course only who sees the area.
   */
  area?: string | null;
  /** P21: Task at stake (tasks, comments, attachments, checklists) – for guests with task sharing */
  task?: string | null;
}

/** Events about content: without a range indication, it would not be clear who is allowed to see them (programming error) */
const CONTENT = /^(journal|list|section|task|comment|attachment|checklist|file|folder|page|talk|share|link|approval|intake|event|decision|people|budget|resource|shift|goal|risk|poll|area\.changed)/;
export const isContentEvent = (type: string) => CONTENT.test(type);

/**
 * Write an event in same Transaction like technical change. When committing, a trigger assigns the order `seq`
 * per stream and shipped NOTIFY (Migration 0000). Without an event, the change in the live matching is missing.
 */
export async function emitEvent(tx: Tx, e: EmitInput): Promise<void> {
  await emitEvents(tx, [e]);
}

/** Keep one event per change, with the same scope checks and metadata as single writes. */
export async function emitEvents(tx: Tx, events: EmitInput[]): Promise<void> {
  if (events.length) await tx.insert(schema.event).values(events.map(eventRow));
}

function eventRow(e: EmitInput): typeof schema.event.$inferInsert {
  const scoped = e.scope.type === 'project' && (isContentEvent(e.type) || e.area !== undefined);
  if (scoped && e.area === undefined) throw new Error(`Ereignis ${e.type} ohne Bereich`);
  return {
    scoped,
    areaId: scoped ? (e.area ?? null) : null,
    taskId: scoped ? (e.task ?? (/^task\./.test(e.type) ? (e.entityId ?? null) : null)) : null,
    scopeType: e.scope.type,
    scopeId: e.scope.id,
    workspaceId: e.workspaceId,
    type: e.type,
    actorId: e.actorId ?? null,
    opId: e.opId ?? null,
    entityId: e.entityId ?? null,
    payload: (e.payload ?? null) as never,
    // ADR 0066: History specifies the rule on whose order was changed
    meta: (e.meta && automationScope.getStore() ? { ...e.meta, via: automationScope.getStore()!.ruleName } : (e.meta ?? null)) as never,
  };
}

/** Personal note “your receipt has changed” – only delivered when committing (package P6) */
export async function notifyInbox(tx: Tx, userId: string): Promise<void> {
  await tx.execute(dsql`select pg_notify('werft_inbox', ${userId})`);
}

/** Personal note “your workspace list has changed” – will only be delivered when committing. */
export async function notifyMeChanged(tx: Tx, userId: string): Promise<void> {
  await tx.execute(dsql`select pg_notify('werft_me', ${userId})`);
}

function toDto(row: typeof schema.event.$inferSelect): EventDto {
  return {
    scope: { type: row.scopeType as Scope['type'], id: row.scopeId },
    seq: row.seq ?? 0,
    type: row.type as EventType,
    entityId: row.entityId,
    opId: row.opId,
    actorId: row.actorId,
    payload: row.payload,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Event and access details (for delivery per connection) */
export interface StoredEvent {
  event: EventDto;
  scoped: boolean;
  areaId: string | null;
  taskId: string | null;
}

export async function eventsAfter(scope: Scope, after: number, limit: number): Promise<StoredEvent[]> {
  const rows = await db
    .select()
    .from(schema.event)
    .where(and(eq(schema.event.scopeType, scope.type), eq(schema.event.scopeId, scope.id), gt(schema.event.seq, after)))
    .orderBy(asc(schema.event.seq))
    .limit(limit);
  return rows.map((r) => ({ event: toDto(r), scoped: r.scoped, areaId: r.areaId, taskId: r.taskId }));
}

/** Cursor for a snapshot: read in the same transaction as the data so that nothing is lost. */
export async function lastSeq(q: Tx | typeof db, scope: Scope): Promise<number> {
  const [row] = await q
    .select({ seq: dsql<string>`coalesce(max(${schema.event.seq}), 0)` })
    .from(schema.event)
    .where(and(eq(schema.event.scopeType, scope.type), eq(schema.event.scopeId, scope.id)));
  return Number(row?.seq ?? 0);
}

type ScopeListener = (scope: Scope) => void;
const scopeListeners = new Set<ScopeListener>();
export function onScopeChanged(fn: ScopeListener): () => void {
  scopeListeners.add(fn);
  return () => scopeListeners.delete(fn);
}

type InboxListener = (userId: string) => void;
const inboxListeners = new Set<InboxListener>();
export function onInbox(fn: InboxListener): () => void {
  inboxListeners.add(fn);
  return () => inboxListeners.delete(fn);
}

/** ADR 0364: “writes...” – volatilely distributed over NOTIFY (multiple server instances), nothing is stored */
export interface TypingSignal { c: string; u: string; to: string[] }
type TypingListener = (signal: TypingSignal) => void;
const typingListeners = new Set<TypingListener>();
export function onTyping(fn: TypingListener): () => void {
  typingListeners.add(fn);
  return () => typingListeners.delete(fn);
}
export async function notifyTyping(signal: TypingSignal): Promise<void> {
  await sql`select pg_notify('werft_typing', ${JSON.stringify(signal)})`;
}

type MeListener = (userId: string) => void;
const meListeners = new Set<MeListener>();
export function onMeChanged(fn: MeListener): () => void {
  meListeners.add(fn);
  return () => meListeners.delete(fn);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** NOTIFY only awakens; the events themselves fetches each connection from the table via their cursor. */
export async function startEventListeners(): Promise<void> {
  await sql.listen('werft_events', (payload) => {
    const [type, id] = payload.split(':');
    if ((type !== 'workspace' && type !== 'project') || !id || !uuid.test(id)) return;
    for (const fn of scopeListeners) {
      try {
        fn({ type, id });
      } catch (err) {
        console.error('Ereignis verteilen', err);
      }
    }
  });
  await sql.listen('werft_me', (payload) => {
    if (!payload || payload.length > 100) return;
    for (const fn of meListeners) fn(payload);
  });
  await sql.listen('werft_typing', (payload) => {
    if (!payload || payload.length > 8000) return;
    try {
      const v = JSON.parse(payload) as TypingSignal;
      if (typeof v.c !== 'string' || typeof v.u !== 'string' || !Array.isArray(v.to)) return;
      for (const fn of typingListeners) fn(v);
    } catch {
      // Broken message – ignore
    }
  });
  await sql.listen('werft_inbox', (payload) => {
    if (!payload || payload.length > 100) return;
    for (const fn of inboxListeners) fn(payload);
  });
}
