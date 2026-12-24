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
 * Eine WebSocket-Verbindung je Browser-Tab (Leitlinie, Seite 8, Muster aus KaBa):
 * - Live und Nachlieferung laufen über denselben Weg (`pump` liest ab dem Cursor aus der Ereignistabelle) –
 *   so kann nichts überholen oder verloren gehen. NOTIFY weckt nur.
 * - Abonnement, Nachlieferung und Live-Verteilung prüfen den aktuellen Zugriff. Bei Entzug endet das Abo
 *   (`revoked`), der Client räumt seine Daten.
 */
const BATCH = 500;

interface Feed {
  scope: Scope;
  cursor: number;
  chain: Promise<void>;
  queued: boolean;
  /** Zugriffsbereich (P15) für Projektströme; neu berechnet, wenn sich Bereiche, Teams oder Mitglieder ändern */
  access: Access | null;
}

/** Ereignisse, nach denen der Zugriffsbereich einer Verbindung neu berechnet wird */
const ACCESS_EVENTS = new Set(['access.changed', 'area.changed', 'area.removed', 'project.member.changed', 'project.member.removed']);

interface Conn {
  sessionId: string;
  ws: WSContext;
  userId: string;
  name: string;
  feeds: Map<string, Feed>;
  /** Präsenz (P9): in welchem Projekt diese Verbindung gerade ist und welche Aufgabe offen ist */
  presence: { projectId: string; taskId: string | null } | null;
  /** Gemeinsames Schreiben (P12): diese Verbindung als Teilnehmerin der Seiten-Räume */
  peer: rooms.Peer;
  pages: Set<string>;
  /** ADR 0364: zuletzt gemeldetes „schreibt …“ je Chat (Drosselung) */
  typing: Map<string, number>;
}

const conns = new Set<Conn>();

function send(ws: WSContext, msg: ServerMessage) {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    /* Verbindung bereits zu */
  }
}

/** F4 (ADR 0284): one serialization per event for all recipients without adjustments */
const serialized = new WeakMap<object, string>();
function sendEvent(ws: WSContext, event: StoredEvent['event']) {
  let text = serialized.get(event);
  if (!text) {
    text = JSON.stringify({ type: 'event', event } satisfies ServerMessage);
    serialized.set(event, text);
  }
  try {
    ws.send(text);
  } catch {
    /* Verbindung bereits zu */
  }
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

/* ---------- Präsenz (P9) ----------
 * Flüchtig: wer gerade im Projekt ist und welche Aufgabe offen hat. Nur Verbindungen mit Abo des Projekts (also mit
 * Leserecht) können sich melden und bekommen den Stand. Nichts davon landet im Ereignisprotokoll.
 * ADR 0275: Mit mehreren Server-Prozessen schickt jeder Prozess seinen Stand je Projekt an die anderen (NOTIFY),
 * bei jeder Änderung und alle 20 s; fremde Stände ohne Lebenszeichen seit 60 s verfallen.
 */
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const projectKey = (id: string) => scopeKey({ type: 'project', id });
const pendingPresence = new Map<string, ReturnType<typeof setTimeout>>();
/** Stand der anderen Prozesse: Prozess → Projekt → Personen */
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

/** Gebündelt (50 ms) an alle Abonnenten des Projekts in diesem Prozess senden */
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

/** Lokale Änderung: eigene Abonnenten informieren und den eigenen Stand an die anderen Prozesse schicken */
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
  // Lebenszeichen ersetzt den ganzen Stand des Prozesses; Einzeländerungen nur das Projekt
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

function pump(conn: Conn, feed: Feed) {
  if (feed.queued) return;
  feed.queued = true;
  feed.chain = feed.chain
    .then(async () => {
      feed.queued = false;
      const key = scopeKey(feed.scope);
      if (conn.feeds.get(key) !== feed) return;
      for (;;) {
        const batch = await sharedEventsAfter(feed.scope, feed.cursor, BATCH + 1);
        if (batch.length > BATCH) {
          // Zu weit zurück: Client lädt den Stand neu und abonniert erneut
          conn.feeds.delete(key);
          send(conn.ws, { type: 'resync', scope: feed.scope });
          return;
        }
        for (const { event, scoped, areaId, taskId } of batch) {
          if (event.type === 'workspace.deleted') return revoke(conn, feed);
          // Mitgliedschaft der verbundenen Person geändert: Zugriff vor der Zustellung neu prüfen
          if (
            (event.type === 'member.changed' || event.type === 'member.removed' || event.type === 'project.member.changed' || event.type === 'project.member.removed') &&
            event.entityId === conn.userId
          ) {
            if (!(await canRead(conn.userId, feed.scope))) return revoke(conn, feed);
          }
          if (feed.scope.type === 'project' && ACCESS_EVENTS.has(event.type)) {
            // Zugriffsbereich neu berechnen; offene Seiten, die nun verborgen sind, verlassen
            const next = await projectAccess(conn.userId, feed.scope.id);
            if (!next) return revoke(conn, feed);
            feed.access = next;
            await rooms.recheck(conn.peer, feed.scope.id, conn.pages, (areaId) => next.sees(areaId));
          }
          feed.cursor = event.seq;
          if (!seesEvent(feed.access ?? undefined, { scoped, areaId, taskId, type: event.type })) continue;
          // Gäste sehen Namen, keine Adressen; mit Bereichsfreigabe keinen Projektstatus (P15)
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
          sendEvent(conn.ws, event);
        }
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

/** ADR 0364: „schreibt …“ – nur Mitglieder des Chats, gedrosselt, nur zwischen Personen, die das teilen */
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

/** Nachrichten des gemeinsamen Schreibens an die Seiten-Räume weitergeben (je Verbindung höchstens 20 Seiten) */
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
      // Nach Registrierung prüfen: Ein gleichzeitiger Sitzungsentzug darf zwischen Handshake und onOpen nicht verloren gehen.
      if (!(await db.select({ id: schema.session.id }).from(schema.session).where(and(eq(schema.session.id, conn.sessionId), gt(schema.session.expiresAt, new Date())))).length) { ws.close(4401, 'session-ended'); return; }
      // Der persönliche Eingang hat keinen Ereignis-Cursor. Nach der Registrierung neu laden lassen:
      // Hinweise zwischen dem ersten HTTP-Abruf und dem Socket-Aufbau (oder während einer Netzlücke)
      // dürfen nicht bis zum nächsten Hinweis unsichtbar bleiben.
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
        const feed: Feed = { scope: msg.scope, cursor: Math.max(0, Number(msg.after) || 0), chain: Promise.resolve(), queued: false, access };
        conn.feeds.set(scopeKey(msg.scope), feed);
        pump(conn, feed);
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
/** ADR 0283: on shutdown – clients reconnect (to another process behind the load balancer) */
export function closeAllSockets(code: number, reason: string) {
  for (const c of conns) {
    try {
      c.ws.close(code, reason);
    } catch {
      /* already gone */
    }
  }
}
