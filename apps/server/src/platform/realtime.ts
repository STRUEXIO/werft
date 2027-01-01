import { and, eq, gt } from 'drizzle-orm';
import { db, schema } from './db/index.js';
import type { WSContext } from 'hono/ws';
import { trustedRequestOrigin } from '../app/request-origin.js';
import { scopeKey, type ClientMessage, type PresenceDto, type Scope, type ServerMessage } from '@werft/contracts';
import { seesEvent, type Access } from '../modules/access/service.js';
import { canReadProject, projectAccess } from '../modules/projects/policy.js';
import { canReadWorkspace } from '../modules/workspaces/policy.js';
import * as rooms from '../modules/docs/rooms.js';
import { auth } from './auth.js';
import { eventsAfter, notifyTyping, onInbox, onMeChanged, onScopeChanged, onTyping, type StoredEvent } from './events.js';
import { publish, subscribe } from './cluster.js';

/**
 * One WebSocket connection per browser tab (guideline, page 8, sample from KaBa): - Live and re-delivery run
 * the same way (in German)`pump` Reads from the cursor from the event table – so nothing can overtake or get
 * lost. NOTIFY - Subscription, re-delivery and live distribution check the current access`revoked`, the client
 * clears his data.
 */
const BATCH = 500;

interface Feed {
  taskBatches: boolean;
  scope: Scope;
  cursor: number;
  chain: Promise<void>;
  queued: boolean;
  /** Access area (P15) for project flows; recalculated when areas, teams or members change */
  access: Access | null;
}

/** Events after which the access area of a connection is recalculated */
const ACCESS_EVENTS = new Set(['access.changed', 'area.changed', 'area.removed', 'project.member.changed', 'project.member.removed']);

interface Conn {
  sessionId: string;
  ws: WSContext;
  userId: string;
  name: string;
  feeds: Map<string, Feed>;
  /** Presence (P9): in which project this connection is currently and which task is open */
  presence: { projectId: string; taskId: string | null } | null;
  /** Joint letter (P12): this connection as a participant in the page rooms */
  peer: rooms.Peer;
  pages: Set<string>;
  /** ADR 0364: last reported “writes...” per chat (twist) */
  typing: Map<string, number>;
}

const conns = new Set<Conn>();

function send(ws: WSContext, msg: ServerMessage) {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    /* Connection already to */
  }
}

/** F4 (ADR 0284): one serialization per event for all recipients without adjustments */
const serialized = new WeakMap<object, { text: string; bytes: number }>();
function eventFrame(event: StoredEvent['event']) {
  let frame = serialized.get(event);
  if (!frame) {
    const text = JSON.stringify({ type: 'event', event } satisfies ServerMessage);
    frame = { text, bytes: Buffer.byteLength(text) };
    serialized.set(event, frame);
  }
  return frame;
}

function sendFrame(ws: WSContext, text: string) {
  try {
    ws.send(text);
  } catch {
    // A disconnected client resumes from its own cursor.
  }
}

// Only group adjacent, already authorized events in this read. Never queue across an
// access check or wait for more events. Leave oversized individual frames unchanged.
function taskFrames(ws: WSContext) {
  const pending: string[] = [];
  let bytes = 0;
  function flush() {
    if (!pending.length) return;
    sendFrame(ws, pending.length === 1 ? pending[0]! : `{"type":"task-batch","items":[${pending.join(',')}]}`);
    pending.length = 0;
    bytes = 0;
  }
  return {
    flush,
    add(frame: { text: string; bytes: number }) {
      if (pending.length === 50 || bytes + frame.bytes + 64 > 128 * 1024) flush();
      pending.push(frame.text);
      bytes += frame.bytes + 1;
    },
  };
}

/**
 * F4 (ADR 0284): with hundreds of connections on one project every change used to start one database query per
 * connection – the pool filled up and ordinary requests waited seconds. Connections at the same cursor now share one
 * query. A query is only shared within one notification generation: a query that started before the notification of
 * a newer event may not contain it, so a pump woken by that notification starts its own.
 */
const generation = new Map<string, number>();
const inflight = new Map<string, Promise<StoredEvent[]>>();
function sharedEventsAfter(scope: Scope, after: number, limit: number): Promise<StoredEvent[]> {
  const key = `${scopeKey(scope)}|${after}|${limit}|${generation.get(scopeKey(scope)) ?? 0}`;
  let p = inflight.get(key);
  if (!p) {
    p = eventsAfter(scope, after, limit).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

async function canRead(userId: string, scope: Scope): Promise<boolean> {
  if (scope.type === 'workspace') return canReadWorkspace(userId, scope.id);
  return canReadProject(userId, scope.id);
}

function revoke(conn: Conn, feed: Feed) {
  conn.feeds.delete(scopeKey(feed.scope));
  send(conn.ws, { type: 'revoked', scope: feed.scope });
  if (feed.scope.type === 'project') {
    leaveProject(conn, feed.scope.id);
    for (const id of rooms.leaveProjectRooms(conn.peer, feed.scope.id)) conn.pages.delete(id);
  }
}

/*
 * ---------- Presence (P9) Fugitive: who is currently in the project and what task is open. Only connections
 * with a subscription to the project (i.e. with reading rights) can get in touch and get the status. None of it
 * ends up in the event log. ADR 0275: With several server processes, each process sends its stand to the others
 * per project ()NOTIFY, at every change and every 20 s; foreign estates without signs of life expired since 60
 * s. ----------
 */
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const projectKey = (id: string) => scopeKey({ type: 'project', id });
const pendingPresence = new Map<string, ReturnType<typeof setTimeout>>();
/** Status of other processes: Process → Project → Persons */
const remotePresence = new Map<string, { at: number; projects: Map<string, PresenceDto[]> }>();
const PRESENCE_BEAT_MS = 20_000;
const PRESENCE_TTL_MS = 60_000;

function localPresenceOf(projectId: string): PresenceDto[] {
  const key = projectKey(projectId);
  const people = new Map<string, PresenceDto>();
  for (const c of conns) {
    if (c.presence?.projectId !== projectId || !c.feeds.has(key)) continue;
    const p = people.get(c.userId) ?? { userId: c.userId, name: c.name, taskIds: [] };
    if (c.presence.taskId && !p.taskIds.includes(c.presence.taskId)) p.taskIds.push(c.presence.taskId);
    people.set(c.userId, p);
  }
  return [...people.values()];
}

function presenceOf(projectId: string): PresenceDto[] {
  const people = new Map<string, PresenceDto>();
  const now = Date.now();
  const all = [localPresenceOf(projectId), ...[...remotePresence.values()].filter((r) => now - r.at < PRESENCE_TTL_MS).map((r) => r.projects.get(projectId) ?? [])];
  for (const list of all) {
    for (const x of list) {
      const p = people.get(x.userId) ?? { userId: x.userId, name: x.name, taskIds: [] };
      for (const t of x.taskIds) if (!p.taskIds.includes(t)) p.taskIds.push(t);
      people.set(x.userId, p);
    }
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/** Bundled (50 ms) to send to all project subscribers in this process */
function sendPresence(projectId: string) {
  if (pendingPresence.has(projectId)) return;
  pendingPresence.set(
    projectId,
    setTimeout(() => {
      pendingPresence.delete(projectId);
      const key = projectKey(projectId);
      const people = presenceOf(projectId);
      for (const c of conns) if (c.feeds.has(key)) send(c.ws, { type: 'presence', projectId, people });
    }, 50),
  );
}

/** Local change: inform your own subscribers and send your own stand to the other processes */
function broadcastPresence(projectId: string) {
  sendPresence(projectId);
  void publish('werft_presence', { projects: { [projectId]: localPresenceOf(projectId) } });
}

subscribe('werft_presence', (msg) => {
  const origin = String(msg.o);
  const projects = msg.projects as Record<string, PresenceDto[]> | undefined;
  if (!projects || typeof projects !== 'object') return;
  const entry = remotePresence.get(origin) ?? { at: 0, projects: new Map<string, PresenceDto[]>() };
  entry.at = Date.now();
  // Signs of life replace the whole state of the process; individual changes only the project
  if (msg.full === true) {
    const before = [...entry.projects.keys()];
    entry.projects = new Map();
    for (const id of before) if (!(id in projects)) sendPresence(id);
  }
  for (const [projectId, people] of Object.entries(projects)) {
    if (!uuidRe.test(projectId) || !Array.isArray(people)) continue;
    entry.projects.set(projectId, people.filter((p) => p && typeof p.userId === 'string' && typeof p.name === 'string').map((p) => ({ userId: p.userId, name: p.name, taskIds: (Array.isArray(p.taskIds) ? p.taskIds : []).filter((t) => typeof t === 'string' && uuidRe.test(t)) })));
    sendPresence(projectId);
  }
  remotePresence.set(origin, entry);
});

setInterval(() => {
  const projects: Record<string, PresenceDto[]> = {};
  for (const c of conns) if (c.presence && !(c.presence.projectId in projects)) projects[c.presence.projectId] = localPresenceOf(c.presence.projectId);
  if (Object.keys(projects).length || remotePresence.size) void publish('werft_presence', { projects, full: true });
  const now = Date.now();
  for (const [origin, r] of remotePresence) {
    if (now - r.at < PRESENCE_TTL_MS) continue;
    remotePresence.delete(origin);
    for (const id of r.projects.keys()) sendPresence(id);
  }
}, PRESENCE_BEAT_MS).unref();

function leaveProject(conn: Conn, projectId: string) {
  if (conn.presence?.projectId !== projectId) return;
  conn.presence = null;
  broadcastPresence(projectId);
}

// Probe only on subscription. Keep the normal batch check for changes arriving during this query.
async function exceedsReplayLimit(scope: Scope, cursor: number) {
  const e = schema.event;
  const rows = await db.select({ seq: e.seq }).from(e)
    .where(and(eq(e.scopeType, scope.type), eq(e.scopeId, scope.id), gt(e.seq, cursor)))
    .offset(BATCH).limit(1);
  return rows.length > 0;
}

function pump(conn: Conn, feed: Feed, initial = false) {
  if (feed.queued) return;
  feed.queued = true;
  feed.chain = feed.chain
    .then(async () => {
      feed.queued = false;
      const key = scopeKey(feed.scope);
      if (conn.feeds.get(key) !== feed) return;
      for (;;) {
        const overflow = initial && await exceedsReplayLimit(feed.scope, feed.cursor);
        const batch = overflow ? null : await sharedEventsAfter(feed.scope, feed.cursor, BATCH + 1);
        if (conn.feeds.get(key) !== feed) return;
        if (!batch || batch.length > BATCH) {
          // Too far back: Client reloads the status and subscribes again
          conn.feeds.delete(key);
          send(conn.ws, { type: 'resync', scope: feed.scope });
          return;
        }
        const frames = feed.taskBatches && batch.length > 1 ? taskFrames(conn.ws) : null;
        for (const { event, scoped, areaId, taskId } of batch) {
          if (event.type !== 'task.changed') frames?.flush();
          if (event.type === 'workspace.deleted') return revoke(conn, feed);
          // Membership of the connected person changed: re-check access before delivery
          if (
            (event.type === 'member.changed' || event.type === 'member.removed' || event.type === 'project.member.changed' || event.type === 'project.member.removed') &&
            event.entityId === conn.userId
          ) {
            if (!(await canRead(conn.userId, feed.scope))) return revoke(conn, feed);
          }
          if (feed.scope.type === 'project' && ACCESS_EVENTS.has(event.type)) {
            // Recalculate access area; leave open pages that are now hidden
            const next = await projectAccess(conn.userId, feed.scope.id);
            if (!next) return revoke(conn, feed);
            feed.access = next;
            await rooms.recheck(conn.peer, feed.scope.id, conn.pages, (areaId) => next.sees(areaId));
          }
          feed.cursor = event.seq;
          if (!seesEvent(feed.access ?? undefined, { scoped, areaId, taskId, type: event.type })) continue;
          // Guests see names, not addresses; with area release no project status (P15)
          if (feed.access?.guest && event.payload && typeof event.payload === 'object') {
            if (event.type === 'project.member.changed') {
              send(conn.ws, { type: 'event', event: { ...event, payload: { ...(event.payload as object), email: '' } } });
              continue;
            }
            if (event.type === 'project.updated' && !feed.access.general) {
              send(conn.ws, { type: 'event', event: { ...event, payload: { ...(event.payload as object), health: null } } });
              continue;
            }
          }
          const frame = eventFrame(event);
          if (frames && event.type === 'task.changed') frames.add(frame);
          else sendFrame(conn.ws, frame.text);
        }
        frames?.flush();
        if (batch.length <= BATCH) return;
      }
    })
    .catch((err) => console.error('Ereignisse zustellen', err));
}

onScopeChanged((scope) => {
  const key = scopeKey(scope);
  generation.set(key, (generation.get(key) ?? 0) + 1);
  for (const conn of conns) {
    const feed = conn.feeds.get(key);
    if (feed) pump(conn, feed);
  }
});

onInbox((userId) => {
  for (const conn of conns) if (conn.userId === userId) send(conn.ws, { type: 'inbox' });
});

onTyping(({ c, u, to }) => {
  for (const conn of conns) if (conn.userId !== u && to.includes(conn.userId)) send(conn.ws, { type: 'chat-typing', conversationId: c, userId: u });
});

/** ADR 0364: “writes...” – only members of the chat, throttled, only between people who share the */
async function chatTyping(conn: Conn, conversationId: unknown) {
  if (typeof conversationId !== 'string' || !uuidRe.test(conversationId)) return;
  const now = Date.now();
  if (now - (conn.typing.get(conversationId) ?? 0) < 2500) return;
  conn.typing.set(conversationId, now);
  if (conn.typing.size > 50) for (const [k, t] of conn.typing) if (now - t > 60_000) conn.typing.delete(k);
  const members = await db
    .select({ id: schema.conversationMember.userId, receipts: schema.chatProfile.receipts })
    .from(schema.conversationMember)
    .leftJoin(schema.chatProfile, eq(schema.chatProfile.userId, schema.conversationMember.userId))
    .where(eq(schema.conversationMember.conversationId, conversationId));
  const me = members.find((m) => m.id === conn.userId);
  if (!me || me.receipts === false) return;
  const to = members.filter((m) => m.id !== conn.userId && m.receipts !== false).map((m) => m.id);
  if (to.length) await notifyTyping({ c: conversationId, u: conn.userId, to });
}

onMeChanged(async (userId) => {
  for (const conn of conns) {
    if (conn.userId !== userId) continue;
    send(conn.ws, { type: 'me-changed' });
    const active = await db.select({ id: schema.session.id }).from(schema.session).where(and(eq(schema.session.id, conn.sessionId), gt(schema.session.expiresAt, new Date())));
    if (!active.length) { for (const feed of [...conn.feeds.values()]) revoke(conn, feed); conn.ws.close(4401, 'session-ended'); continue; }
    for (const feed of [...conn.feeds.values()]) {
      if (!(await canRead(userId, feed.scope))) revoke(conn, feed);
    }
  }
});

const validScope = (s: unknown): s is Scope =>
  !!s && typeof s === 'object' && ((s as Scope).type === 'workspace' || (s as Scope).type === 'project') && uuidRe.test(String((s as Scope).id));

/** Share messages from the joint letter to the page rooms (maximum 20 pages per connection) */
async function collab(conn: Conn, msg: ClientMessage) {
  if (!('pageId' in msg) || typeof msg.pageId !== 'string' || !uuidRe.test(msg.pageId)) return;
  const pageId = msg.pageId;
  switch (msg.type) {
    case 'y-join': {
      if (!conn.pages.has(pageId) && conn.pages.size >= 20) return send(conn.ws, { type: 'y-error', pageId, message: 'Zu viele offene Seiten.', fatal: true });
      const docId = typeof msg.docId === 'string' && uuidRe.test(msg.docId) ? msg.docId : null;
      const sv = typeof msg.sv === 'string' ? msg.sv : null;
      if (await rooms.join(conn.peer, pageId, docId, sv)) conn.pages.add(pageId);
      else conn.pages.delete(pageId);
      return;
    }
    case 'y-leave':
      conn.pages.delete(pageId);
      return rooms.leave(conn.peer, pageId);
    case 'y-update':
      if (typeof msg.update === 'string') await rooms.update(conn.peer, pageId, msg.update, Number(msg.seq));
      return;
    case 'y-awareness':
      if (typeof msg.update === 'string') rooms.awareness(conn.peer, pageId, msg.update);
      return;
    case 'y-flush':
      return rooms.flush(conn.peer, pageId);
  }
}

export function wsHandlers(headers: Headers) {
  let conn: Conn | null = null;
  const originAllowed = trustedRequestOrigin(headers);
  const ready = originAllowed ? auth.api.getSession({ headers }) : Promise.resolve(null);

  return {
    async onOpen(_evt: Event, ws: WSContext) {
      if (!originAllowed) { ws.close(4403, 'origin-not-allowed'); return; }
      const session = await ready;
      if (!session) {
        send(ws, { type: 'error', message: 'Nicht angemeldet' });
        ws.close(4401, 'unauthorized');
        return;
      }
      const userId = session.user.id;
      conn = { ws, userId, sessionId: session.session.id, name: session.user.name, feeds: new Map(), presence: null, peer: { userId, send: (m) => send(ws, m) }, pages: new Set(), typing: new Map() };
      conns.add(conn);
      // Check after registration: A simultaneous session withdrawal must not be lost between Handshake and onOpen.
      if (!(await db.select({ id: schema.session.id }).from(schema.session).where(and(eq(schema.session.id, conn.sessionId), gt(schema.session.expiresAt, new Date())))).length) { ws.close(4401, 'session-ended'); return; }
      // The personal inbox has no event cursor.
      // Notes between the first HTTP retrieval and the socket buildup (or during a network gap)
      // must not remain invisible until the next notice.
      send(ws, { type: 'inbox' });
    },
    async onMessage(evt: MessageEvent, ws: WSContext) {
      await ready;
      if (!conn) return;
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(evt.data)) as ClientMessage;
      } catch {
        return;
      }
      if (msg.type === 'ping') return send(ws, { type: 'pong' });
      if (msg.type === 'presence') {
        const before = conn.presence?.projectId ?? null;
        const projectId = msg.projectId && uuidRe.test(msg.projectId) && conn.feeds.has(projectKey(msg.projectId)) ? msg.projectId : null;
        const taskId = projectId && msg.taskId && uuidRe.test(msg.taskId) ? msg.taskId : null;
        conn.presence = projectId ? { projectId, taskId } : null;
        if (before && before !== projectId) broadcastPresence(before);
        if (projectId) broadcastPresence(projectId);
        return;
      }
      if (msg.type === 'chat-typing') return void chatTyping(conn, msg.conversationId).catch(() => {});
      if (msg.type.startsWith('y-')) return collab(conn, msg);
      if ((msg.type === 'subscribe' || msg.type === 'unsubscribe') && !validScope(msg.scope)) return;
      if (msg.type === 'unsubscribe') {
        conn.feeds.delete(scopeKey(msg.scope));
        if (msg.scope.type === 'project') leaveProject(conn, msg.scope.id);
        return;
      }
      if (msg.type === 'subscribe') {
        if (conn.feeds.size >= 50) return send(ws, { type: 'error', message: 'Zu viele Abonnements' });
        if (!(await canRead(conn.userId, msg.scope))) return send(ws, { type: 'revoked', scope: msg.scope });
        const access = msg.scope.type === 'project' ? await projectAccess(conn.userId, msg.scope.id) : null;
        if (msg.scope.type === 'project' && !access) return send(ws, { type: 'revoked', scope: msg.scope });
        const feed: Feed = { taskBatches: msg.taskBatches === true, scope: msg.scope, cursor: Math.max(0, Number(msg.after) || 0), chain: Promise.resolve(), queued: false, access };
        conn.feeds.set(scopeKey(msg.scope), feed);
        pump(conn, feed, true);
        await feed.chain;
        if (conn.feeds.get(scopeKey(msg.scope)) === feed) {
          send(ws, { type: 'subscribed', scope: msg.scope, lastSeq: feed.cursor });
          if (msg.scope.type === 'project') send(ws, { type: 'presence', projectId: msg.scope.id, people: presenceOf(msg.scope.id) });
        }
      }
    },
    onClose() {
      if (!conn) return;
      conns.delete(conn);
      if (conn.presence) broadcastPresence(conn.presence.projectId);
      rooms.leaveAll(conn.peer, conn.pages);
      conn.pages.clear();
    },
  };
}

export const connectionCount = () => conns.size;
