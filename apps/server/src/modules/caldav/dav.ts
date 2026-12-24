/*
 * ADR 0370: CalDAV server for tasks (RFC 4791 + RFC 6578 sync, VTODO only) at `/dav/`. Sign-in with a CalDAV access
 * (Basic auth: any user name, the app password; or Bearer). Like the MCP server (ADR 0274) every read and write goes
 * through the normal API routes of this app with the same access, so rights, private areas, versions, status rules,
 * history and events are those of the user interface. This module only translates protocol ↔ tasks.
 */
import { randomBytes } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type { Context, Hono } from 'hono';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import type { MyDayDto, TaskDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import { db, schema } from '../../platform/db/index.js';
import { clientIp } from '../../platform/request.js';
import { calendarOf } from '../workspaces/calendar.js';
import { caldavUser, type CalDavWho } from './access.js';
import { calendarObject, descriptionIn, etagOf, parseTodo, type TodoTask } from './ical.js';
import { repeatToRrule, rruleToRepeat, sameRule } from './rrule.js';

const { caldavItem, caldavSync, project, user } = schema;
type Json = Record<string, unknown>;
type Call = (method: string, path: string, body?: Json) => Promise<{ status: number; data: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any

const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/"';
const ROOT = '/dav/';
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const opId = () => randomBytes(16).toString('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, isArray: (name) => name === 'href', parseTagValue: false, trimValues: true });

/* ---------- the person's collections and their tasks ---------- */

interface Collection {
  key: string; // `myday` or `p-<projectId>`
  name: string;
  color: string | null;
  projectId: string | null;
  order: number;
}
interface Item {
  name: string;
  uid: string;
  task: TaskDto;
  projectName: string | null;
  ics: string;
  etag: string;
}

class Session {
  private zone: string | null = null;
  private colls: Collection[] | null = null;
  private itemCache = new Map<string, Item[]>();
  private snapshots = new Map<string, any>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  readonly host = new URL(config.publicUrl).host;
  constructor(
    readonly who: CalDavWho,
    readonly call: Call,
  ) {}
  get id() {
    return this.who.access.id;
  }
  get settings() {
    return this.who.access.settings;
  }
  get writable() {
    return this.who.token.scope === 'write';
  }
  get de() {
    return this.who.user.language !== 'en';
  }
  async tz() {
    this.zone ??= (await calendarOf(this.who.access.workspaceId)).zone;
    return this.zone;
  }
  async snapshot(pid: string) {
    if (!this.snapshots.has(pid)) {
      const r = await this.call('GET', `/api/projects/${pid}/snapshot`);
      this.snapshots.set(pid, r.status === 200 ? r.data : null);
    }
    return this.snapshots.get(pid);
  }
  async collections(): Promise<Collection[]> {
    if (this.colls) return this.colls;
    const out: Collection[] = [];
    if (this.settings.myDay !== 'off') out.push({ key: 'myday', name: this.de ? 'Mein Tag' : 'My day', color: null, projectId: null, order: 0 });
    let order = 1;
    for (const pid of this.who.projectIds) {
      const snap = await this.snapshot(pid);
      // no access any more (left, archived, trashed, policy) = the list does not exist
      if (!snap?.project || snap.project.archived) continue;
      out.push({ key: `p-${pid}`, name: snap.project.name, color: typeof snap.project.color === 'string' && snap.project.color.startsWith('#') ? snap.project.color : null, projectId: pid, order: order++ });
    }
    this.colls = out;
    return out;
  }
  async collection(key: string) {
    return (await this.collections()).find((c) => c.key === key) ?? null;
  }
  private keep(t: TaskDto, mineOnly: boolean) {
    if (mineOnly && !t.assigneeIds.includes(this.who.user.id)) return false;
    if (this.settings.onlyDue && !t.dueDate) return false;
    return true;
  }
  private async projectTasks(pid: string): Promise<TaskDto[]> {
    const out: TaskDto[] = [];
    const page = async (qs: string) => {
      let after: string | null = null;
      for (let i = 0; i < 20; i++) {
        const r = await this.call('GET', `/api/projects/${pid}/tasks?${qs}&limit=500${after ? `&after=${encodeURIComponent(after)}` : ''}`);
        if (r.status !== 200) return;
        out.push(...(r.data.items as TaskDto[]));
        after = r.data.next;
        if (!after) return;
      }
    };
    await page('state=open');
    if (this.settings.doneDays > 0) await page(`state=done&since=${encodeURIComponent(new Date(Date.now() - this.settings.doneDays * 86_400_000).toISOString())}`);
    return out.filter((t) => this.keep(t, this.settings.tasks === 'mine'));
  }
  private async myDayTasks(): Promise<{ task: TaskDto; projectName: string | null }[]> {
    const r = await this.call('GET', '/api/me/day');
    if (r.status !== 200) return [];
    const day = r.data as MyDayDto;
    const all = [...day.items, ...(this.settings.doneDays > 0 ? day.doneToday : [])];
    const pids = [...new Set(all.map((t) => t.projectId))];
    const inWorkspace = new Set(
      pids.length ? (await db.select({ id: project.id }).from(project).where(and(inArray(project.id, pids), eq(project.workspaceId, this.who.access.workspaceId)))).map((p) => p.id) : [],
    );
    const names = new Map(day.projects.map((p) => [p.id, p.name]));
    const seen = new Set<string>();
    return all
      .filter((t) => inWorkspace.has(t.projectId) && (this.settings.myDay === 'all' || this.who.projectIds.includes(t.projectId)))
      .filter((t) => this.keep(t, false))
      .filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)))
      .map((t) => ({ task: t, projectName: names.get(t.projectId) ?? null }));
  }
  async items(key: string): Promise<Item[]> {
    const hit = this.itemCache.get(key);
    if (hit) return hit;
    const coll = await this.collection(key);
    if (!coll) return [];
    const rows: { task: TaskDto; projectName: string | null }[] = coll.projectId ? (await this.projectTasks(coll.projectId)).map((task) => ({ task, projectName: null })) : await this.myDayTasks();
    const aliases = rows.length ? await db.select().from(caldavItem).where(and(eq(caldavItem.accessId, this.id), eq(caldavItem.collection, key))) : [];
    const byTask = new Map(aliases.map((a) => [a.taskId, a]));
    const zone = await this.tz();
    // ADR 0372: first names of the assignees for the "👤" line
    const ids = [...new Set(rows.flatMap((r) => r.task.assigneeIds))];
    const people = new Map(ids.length ? (await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.name.trim().split(/\s+/)[0] || u.name]) : []);
    const items = rows.map(({ task, projectName }) => {
      const assignees = task.assigneeIds.map((a) => people.get(a)).filter((n): n is string => !!n);
      const alias = byTask.get(task.id);
      const uid = alias?.uid ?? `werft-${task.id}${key === 'myday' ? '-myday' : ''}@${this.host}`;
      const ics = calendarObject(task as TodoTask, { uid, zone, url: `${config.publicUrl}/p/${task.projectId}?aufgabe=${task.id}`, withDescription: this.settings.description, category: projectName, assignees });
      return { name: alias?.name ?? `${task.id}.ics`, uid, task, projectName, ics, etag: etagOf(ics) };
    });
    this.itemCache.set(key, items);
    return items;
  }
  forget(key: string) {
    this.itemCache.delete(key);
  }
  async state(key: string) {
    return Object.fromEntries((await this.items(key)).map((i) => [i.name, i.etag]));
  }
  async ctag(key: string) {
    return etagOf(JSON.stringify(Object.entries(await this.state(key)).sort()));
  }
  /** RFC 6578: a token names a stored state; the same state keeps its token */
  async syncToken(key: string): Promise<string> {
    const state = await this.state(key);
    const [last] = await db.select().from(caldavSync).where(and(eq(caldavSync.accessId, this.id), eq(caldavSync.collection, key))).orderBy(desc(caldavSync.createdAt)).limit(1);
    if (last && JSON.stringify(Object.entries(last.state).sort()) === JSON.stringify(Object.entries(state).sort())) return syncUri(last.id);
    const [row] = await db.insert(caldavSync).values({ accessId: this.id, collection: key, state }).returning({ id: caldavSync.id });
    // keep a month of tokens per collection; older ones make the client sync fully
    await db.delete(caldavSync).where(and(eq(caldavSync.accessId, this.id), eq(caldavSync.collection, key), lt(caldavSync.createdAt, new Date(Date.now() - 30 * 86_400_000))));
    return syncUri(row!.id);
  }
  async storedState(key: string, token: string): Promise<Record<string, string> | null> {
    const id = /\/sync\/([0-9a-f-]{36})$/.exec(token)?.[1];
    if (!id || !uuid.test(id)) return null;
    const [row] = await db.select().from(caldavSync).where(and(eq(caldavSync.id, id), eq(caldavSync.accessId, this.id), eq(caldavSync.collection, key)));
    return row?.state ?? null;
  }
}
const syncUri = (id: string) => `${config.publicUrl}/dav/sync/${id}`;

/* ---------- XML answers ---------- */

const multistatus = (responses: string[]) => `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus ${NS}>${responses.join('')}</d:multistatus>`;
function response(href: string, found: Record<string, string>, missing: string[] = []) {
  const ok = Object.values(found);
  return `<d:response><d:href>${xmlEsc(href)}</d:href>${ok.length ? `<d:propstat><d:prop>${ok.join('')}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>` : ''}${missing.length ? `<d:propstat><d:prop>${missing.join('')}</d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>` : ''}</d:response>`;
}
const gone = (href: string) => `<d:response><d:href>${xmlEsc(href)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;

/** Which properties were asked for: null = all (allprop / empty body) */
function wanted(body: any): string[] | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  const prop = body?.propfind?.prop ?? body?.['sync-collection']?.prop ?? body?.['calendar-multiget']?.prop ?? body?.['calendar-query']?.prop;
  if (!prop || typeof prop !== 'object') return null;
  return Object.keys(prop).filter((k) => !k.startsWith('@_'));
}
/** Answer the asked properties from what we know; unknown asked ones come back as 404 */
function pick(known: Record<string, string>, asked: string[] | null) {
  if (!asked) {
    const { 'calendar-data': _data, ...rest } = known;
    return { found: rest, missing: [] as string[] };
  }
  const found: Record<string, string> = {};
  const missing: string[] = [];
  for (const a of asked) {
    if (known[a] !== undefined) found[a] = known[a]!;
    else missing.push(`<d:${xmlEsc(a.replace(/[^A-Za-z0-9-]/g, ''))}/>`);
  }
  return { found, missing };
}

const privileges = (write: boolean) =>
  `<d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:read-current-user-privilege-set/></d:privilege>${write ? '<d:privilege><d:write/></d:privilege><d:privilege><d:write-content/></d:privilege><d:privilege><d:bind/></d:privilege><d:privilege><d:unbind/></d:privilege>' : ''}</d:current-user-privilege-set>`;

function principalProps(s: Session) {
  const principal = `${ROOT}principals/${s.id}/`;
  return {
    'current-user-principal': `<d:current-user-principal><d:href>${principal}</d:href></d:current-user-principal>`,
    'principal-URL': `<d:principal-URL><d:href>${principal}</d:href></d:principal-URL>`,
    'calendar-home-set': `<c:calendar-home-set><d:href>${ROOT}calendars/${s.id}/</d:href></c:calendar-home-set>`,
    'calendar-user-address-set': `<c:calendar-user-address-set><d:href>mailto:${xmlEsc(s.who.user.email)}</d:href></c:calendar-user-address-set>`,
    displayname: `<d:displayname>${xmlEsc(s.who.user.name)}</d:displayname>`,
    owner: `<d:owner><d:href>${principal}</d:href></d:owner>`,
    'principal-collection-set': `<d:principal-collection-set><d:href>${ROOT}principals/</d:href></d:principal-collection-set>`,
  };
}

async function collectionProps(s: Session, c: Collection) {
  return {
    resourcetype: '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
    displayname: `<d:displayname>${xmlEsc(c.name)}</d:displayname>`,
    'calendar-description': `<c:calendar-description>${xmlEsc(c.projectId ? (s.de ? `Aufgaben aus Werft – ${c.name}` : `Tasks from Werft – ${c.name}`) : s.de ? 'Meine Aufgaben aus Werft' : 'My tasks from Werft')}</c:calendar-description>`,
    'supported-calendar-component-set': '<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>',
    'supported-calendar-data': '<c:supported-calendar-data><c:calendar-data content-type="text/calendar" version="2.0"/></c:supported-calendar-data>',
    'supported-report-set': '<d:supported-report-set><d:supported-report><d:report><c:calendar-multiget/></d:report></d:supported-report><d:supported-report><d:report><c:calendar-query/></d:report></d:supported-report><d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report></d:supported-report-set>',
    getctag: `<cs:getctag>${xmlEsc(await s.ctag(c.key))}</cs:getctag>`,
    'sync-token': `<d:sync-token>${xmlEsc(await s.syncToken(c.key))}</d:sync-token>`,
    ...(c.color ? { 'calendar-color': `<ic:calendar-color>${xmlEsc(c.color)}FF</ic:calendar-color>` } : {}),
    'calendar-order': `<ic:calendar-order>${c.order}</ic:calendar-order>`,
    'current-user-privilege-set': privileges(s.writable && (c.projectId !== null || !!s.settings.defaultProjectId)),
    owner: `<d:owner><d:href>${ROOT}principals/${s.id}/</d:href></d:owner>`,
    'current-user-principal': `<d:current-user-principal><d:href>${ROOT}principals/${s.id}/</d:href></d:current-user-principal>`,
  };
}

function itemProps(i: Item, withData: boolean) {
  return {
    getetag: `<d:getetag>${xmlEsc(i.etag)}</d:getetag>`,
    getcontenttype: '<d:getcontenttype>text/calendar; charset=utf-8; component=VTODO</d:getcontenttype>',
    resourcetype: '<d:resourcetype/>',
    getlastmodified: `<d:getlastmodified>${new Date(i.task.updatedAt).toUTCString()}</d:getlastmodified>`,
    ...(withData ? { 'calendar-data': `<c:calendar-data>${xmlEsc(i.ics)}</c:calendar-data>` } : {}),
  };
}

/* ---------- Handlers ---------- */

type Where = { kind: 'root' } | { kind: 'principals' } | { kind: 'principal' } | { kind: 'home' } | { kind: 'collection'; key: string } | { kind: 'item'; key: string; name: string } | { kind: 'none' };
function where(path: string, s: Session): Where {
  const p = path.replace(/^\/dav/, '').replace(/\/+/g, '/');
  if (p === '' || p === '/') return { kind: 'root' };
  const parts = p.split('/').filter(Boolean).map((x) => decodeURIComponent(x));
  if (parts[0] === 'principals' && parts.length === 1) return { kind: 'principals' };
  if (parts[0] === 'principals' && parts.length === 2 && parts[1] === s.id) return { kind: 'principal' };
  if (parts[0] === 'calendars' && parts[1] === s.id) {
    if (parts.length === 2) return { kind: 'home' };
    if (parts.length === 3) return { kind: 'collection', key: parts[2]! };
    if (parts.length === 4 && /^[^/]{1,200}$/.test(parts[3]!)) return { kind: 'item', key: parts[2]!, name: parts[3]! };
  }
  return { kind: 'none' };
}
const collHref = (s: Session, key: string) => `${ROOT}calendars/${s.id}/${key}/`;
const itemHref = (s: Session, key: string, name: string) => `${collHref(s, key)}${encodeURIComponent(name)}`;

const DAV_HEADERS = { DAV: '1, 3, calendar-access', Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, REPORT' };

export function davHandler(app: Hono<any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return async (c: Context) => {
    const method = c.req.method.toUpperCase();
    if (method === 'OPTIONS') return c.body(null, 200, DAV_HEADERS);
    const auth = c.req.header('authorization') ?? '';
    let secret = '';
    const basic = /^Basic\s+(\S+)$/i.exec(auth)?.[1];
    if (basic) {
      const plain = Buffer.from(basic, 'base64').toString('utf8');
      secret = plain.slice(plain.indexOf(':') + 1);
    } else secret = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? '';
    const who = secret ? await caldavUser(secret) : null;
    if (!who) return c.body('Anmeldung mit einem Werft-CalDAV-Zugang nötig.', 401, { 'WWW-Authenticate': 'Basic realm="Werft", charset="UTF-8"', 'content-type': 'text/plain; charset=utf-8' });
    const outerIp = clientIp(c.req.raw.headers, (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress);
    const call: Call = async (m, path, body) => {
      const r = await app.request(path, {
        method: m,
        headers: { authorization: `Bearer ${secret}`, 'accept-language': who.user.language ?? 'de', ...(outerIp ? { 'x-forwarded-for': outerIp } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: r.status, data };
    };
    const s = new Session(who, call);
    const at = where(c.req.path, s);
    const raw = ['PROPFIND', 'REPORT', 'PROPPATCH', 'PUT'].includes(method) ? await c.req.text() : '';
    let body: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (raw.trim() && method !== 'PUT') {
      try {
        body = parser.parse(raw);
      } catch {
        return c.body('Ungültiges XML.', 400);
      }
    }
    const xml = (text: string, status = 207) => c.body(text, status as 207, { 'content-type': 'application/xml; charset=utf-8', ...DAV_HEADERS });
    const depth = c.req.header('depth') ?? (method === 'PROPFIND' ? 'infinity' : '0');

    switch (method) {
      case 'PROPFIND':
        return xml(await propfind(s, at, wanted(body), depth, c.req.path));
      case 'REPORT':
        return report(s, at, body, xml);
      case 'PROPPATCH': {
        // colours and names belong to Werft – politely refuse every property
        const props = Object.keys(body?.propertyupdate?.set?.prop ?? {}).concat(Object.keys(body?.propertyupdate?.remove?.prop ?? {})).filter((k) => !k.startsWith('@_'));
        const missing = props.map((p) => `<d:${p.replace(/[^A-Za-z0-9-]/g, '')}/>`).join('');
        return xml(multistatus([`<d:response><d:href>${xmlEsc(c.req.path)}</d:href><d:propstat><d:prop>${missing}</d:prop><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response>`]));
      }
      case 'GET':
      case 'HEAD': {
        if (at.kind !== 'item') return at.kind === 'none' ? c.body(null, 404) : c.body('Werft CalDAV', 200, { 'content-type': 'text/plain; charset=utf-8' });
        const item = (await s.items(at.key)).find((i) => i.name === at.name);
        if (!item) return c.body(null, 404);
        const headers = { 'content-type': 'text/calendar; charset=utf-8', ETag: item.etag };
        return method === 'HEAD' ? c.body(null, 200, headers) : c.body(item.ics, 200, headers);
      }
      case 'PUT':
        if (at.kind !== 'item') return c.body(null, 405);
        return put(s, at.key, at.name, raw, c);
      case 'DELETE':
        if (at.kind !== 'item') return c.body(null, 403);
        return remove(s, at.key, at.name, c);
      default:
        return c.body(null, 405, DAV_HEADERS);
    }
  };
}

async function propfind(s: Session, at: Where, asked: string[] | null, depth: string, path: string): Promise<string> {
  const out: string[] = [];
  const self = path.endsWith('/') ? path : `${path}/`;
  switch (at.kind) {
    case 'root':
    case 'principals':
    case 'principal': {
      const known = { ...principalProps(s), resourcetype: at.kind === 'principal' ? '<d:resourcetype><d:principal/></d:resourcetype>' : '<d:resourcetype><d:collection/></d:resourcetype>' };
      const { found, missing } = pick(known, asked);
      out.push(response(self, found, missing));
      break;
    }
    case 'home': {
      const known = { ...principalProps(s), resourcetype: '<d:resourcetype><d:collection/></d:resourcetype>', displayname: '<d:displayname>Werft</d:displayname>', 'current-user-privilege-set': privileges(false) };
      const { found, missing } = pick(known, asked);
      out.push(response(`${ROOT}calendars/${s.id}/`, found, missing));
      if (depth !== '0')
        for (const coll of await s.collections()) {
          const r = pick(await collectionProps(s, coll), asked);
          out.push(response(collHref(s, coll.key), r.found, r.missing));
        }
      break;
    }
    case 'collection': {
      const coll = await s.collection(at.key);
      if (!coll) return multistatus([gone(path)]);
      const r = pick(await collectionProps(s, coll), asked);
      out.push(response(collHref(s, coll.key), r.found, r.missing));
      if (depth !== '0')
        for (const i of await s.items(coll.key)) {
          const ri = pick(itemProps(i, !!asked?.includes('calendar-data')), asked);
          out.push(response(itemHref(s, coll.key, i.name), ri.found, ri.missing));
        }
      break;
    }
    case 'item': {
      const i = (await s.items(at.key)).find((x) => x.name === at.name);
      if (!i) return multistatus([gone(path)]);
      const r = pick(itemProps(i, !!asked?.includes('calendar-data')), asked);
      out.push(response(itemHref(s, at.key, i.name), r.found, r.missing));
      break;
    }
    default:
      out.push(gone(path));
  }
  return multistatus(out);
}

async function report(s: Session, at: Where, body: any, xml: (t: string, status?: number) => Response) { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (at.kind !== 'collection' || !(await s.collection(at.key))) return xml(multistatus([]));
  const key = at.key;
  const asked = wanted(body);
  const withData = !asked || asked.includes('calendar-data');
  const items = await s.items(key);
  const entry = (i: Item) => {
    const r = pick(itemProps(i, withData), asked);
    return response(itemHref(s, key, i.name), r.found, r.missing);
  };
  if (body?.['calendar-multiget']) {
    const hrefs = ([] as string[]).concat(body['calendar-multiget'].href ?? []).map((h) => decodeURIComponent(String(h).split('/').filter(Boolean).at(-1) ?? ''));
    return xml(multistatus(hrefs.map((name) => items.find((i) => i.name === name)).map((i, n) => (i ? entry(i) : gone(itemHref(s, key, hrefs[n]!))))));
  }
  if (body?.['calendar-query']) {
    // only VTODO lives here: a query for other components finds nothing; time ranges and text filters are not applied
    const names: string[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== 'object') return;
      for (const [k, v] of Object.entries(n)) {
        if (k === '@_name' && typeof v === 'string') names.push(v.toUpperCase());
        else walk(v);
      }
    };
    walk(body['calendar-query'].filter);
    if (names.some((n) => n !== 'VCALENDAR' && n !== 'VTODO') && !names.includes('VTODO')) return xml(multistatus([]));
    return xml(multistatus(items.map(entry)));
  }
  if (body?.['sync-collection']) {
    const token = String(body['sync-collection']['sync-token'] ?? '').trim();
    const now = await s.syncToken(key);
    const tokenTag = `<d:sync-token>${xmlEsc(now)}</d:sync-token></d:multistatus>`;
    if (!token) return xml(multistatus(items.map(entry)).replace('</d:multistatus>', tokenTag));
    const before = await s.storedState(key, token);
    if (!before) return xml(`<?xml version="1.0" encoding="utf-8"?>\n<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>`, 403);
    const changed = items.filter((i) => before[i.name] !== i.etag).map(entry);
    const removed = Object.keys(before).filter((n) => !items.some((i) => i.name === n)).map((n) => gone(itemHref(s, key, n)));
    return xml(multistatus([...changed, ...removed]).replace('</d:multistatus>', tokenTag));
  }
  return xml(`<?xml version="1.0" encoding="utf-8"?>\n<d:error xmlns:d="DAV:"><d:supported-report/></d:error>`, 403);
}

/* ---------- writing ---------- */

const davError = (c: Context, status: number, text: string) => c.body(text, status as 403, { 'content-type': 'text/plain; charset=utf-8' });
const apiStatus = (r: { status: number; data: any }) => (r.status === 404 ? 404 : r.status === 409 ? 412 : 403); // eslint-disable-line @typescript-eslint/no-explicit-any
const message = (r: { data: any }) => (typeof r.data?.message === 'string' ? r.data.message : 'Abgelehnt.'); // eslint-disable-line @typescript-eslint/no-explicit-any

async function put(s: Session, key: string, name: string, ics: string, c: Context) {
  if (!s.writable) return davError(c, 403, 'Dieser CalDAV-Zugang darf nur lesen.');
  const coll = await s.collection(key);
  if (!coll) return c.body(null, 404);
  const zone = await s.tz();
  const todo = parseTodo(ics, zone);
  if (!todo) return davError(c, 415, 'Hier gibt es nur Aufgaben (VTODO).');
  const items = await s.items(key);
  const existing = items.find((i) => i.name === name);
  const ifMatch = c.req.header('if-match');
  const ifNoneMatch = c.req.header('if-none-match');
  if (existing && ifNoneMatch === '*') return c.body(null, 412);
  if (ifMatch && ifMatch !== '*' && (!existing || ifMatch !== existing.etag)) return c.body(null, 412);
  if (ifMatch && !existing) return c.body(null, 412);

  if (existing) {
    const t = existing.task;
    const url = `${config.publicUrl}/p/${t.projectId}?aufgabe=${t.id}`;
    const patch: Json = {};
    if (todo.summary && todo.summary !== t.title) patch.title = todo.summary.slice(0, 500);
    if (s.settings.description) {
      const d = descriptionIn(todo.description, url);
      if (d !== (t.description?.trim() || null)) patch.description = d;
    }
    const dueDate = todo.due?.day ?? null;
    const dueTime = dueDate ? (todo.due?.time ?? null) : null;
    if (dueDate !== t.dueDate) patch.dueDate = dueDate;
    if (dueTime !== (t.dueDate ? t.dueTime : null)) patch.dueTime = dueTime;
    // many apps (Apple Reminders) have no start date: a missing DTSTART never clears the start in Werft; a DTSTART
    // equal to the due day is the one Werft writes for repeats (ADR 0371), not a start date
    if (todo.start && todo.start !== t.startDate && (!dueDate || todo.start <= dueDate) && !(t.startDate === null && todo.start === (dueDate ?? t.dueDate))) patch.startDate = todo.start;
    if (t.startDate && dueDate && t.startDate > dueDate && patch.startDate === undefined) patch.startDate = null;
    if (todo.priority !== t.priority) patch.priority = todo.priority;
    if (todo.completed !== !!t.completedAt) patch.completed = todo.completed;
    // ADR 0371: repeat – take an RRULE Werft can express; clear only a rule the app was shown and dropped
    if (todo.rrule) {
      const incoming = rruleToRepeat(todo.rrule, todo.exdates);
      if (incoming && !sameRule(incoming, t.repeat)) patch.repeat = incoming;
    } else if (t.repeat && t.dueDate && !t.completedAt && repeatToRrule(t.repeat) && !todo.completed) patch.repeat = null;
    if (Object.keys(patch).length) {
      const r = await s.call('PATCH', `/api/tasks/${t.id}`, { opId: opId(), expectedVersion: t.version, patch });
      if (r.status >= 400) return davError(c, apiStatus(r), message(r));
    }
    s.forget(key);
    const now = (await s.items(key)).find((i) => i.name === name);
    return c.body(null, 204, now ? { ETag: now.etag } : {});
  }

  // new task: in the project of the list, or for „Mein Tag“ in the chosen default project
  const pid = coll.projectId ?? s.settings.defaultProjectId;
  if (!pid || (!coll.projectId && !s.who.projectIds.includes(pid))) return davError(c, 403, s.de ? 'Neue Aufgaben in „Mein Tag“ brauchen ein Standardprojekt im Zugang.' : 'New tasks in “My day” need a default project in the access.');
  const created = await s.call('POST', `/api/projects/${pid}/tasks`, {
    opId: opId(),
    title: (todo.summary || (s.de ? 'Neue Aufgabe' : 'New task')).slice(0, 500),
    ...(todo.due ? { dueDate: todo.due.day, ...(todo.due.time ? { dueTime: todo.due.time } : {}) } : {}),
    ...(todo.priority ? { priority: todo.priority } : {}),
    assigneeIds: [s.who.user.id],
  });
  if (created.status >= 400) return davError(c, apiStatus(created), message(created));
  const task = created.data as TaskDto;
  const later: Json = {};
  const d = s.settings.description ? descriptionIn(todo.description, `${config.publicUrl}/p/${task.projectId}?aufgabe=${task.id}`) : null;
  if (d) later.description = d;
  // a DTSTART equal to the due day is how apps anchor a repeat – not a start date (ADR 0371)
  if (todo.start && (!todo.due || todo.start < todo.due.day)) later.startDate = todo.start;
  if (todo.rrule) {
    const r = rruleToRepeat(todo.rrule, todo.exdates);
    if (r) later.repeat = r;
  }
  if (todo.completed) later.completed = true;
  if (Object.keys(later).length) await s.call('PATCH', `/api/tasks/${task.id}`, { opId: opId(), expectedVersion: task.version, patch: later });
  await db
    .insert(caldavItem)
    .values({ accessId: s.id, collection: key, name, uid: todo.uid ?? `werft-${task.id}@${s.host}`, taskId: task.id })
    .onConflictDoUpdate({ target: [caldavItem.accessId, caldavItem.collection, caldavItem.name], set: { taskId: task.id, uid: todo.uid ?? `werft-${task.id}@${s.host}` } });
  s.forget(key);
  const now = (await s.items(key)).find((i) => i.name === name);
  return c.body(null, 201, now ? { ETag: now.etag } : {});
}

/** Deleting in the app archives the task in Werft (way back: restore from the archive) */
async function remove(s: Session, key: string, name: string, c: Context) {
  if (!s.writable) return davError(c, 403, 'Dieser CalDAV-Zugang darf nur lesen.');
  const item = (await s.items(key)).find((i) => i.name === name);
  if (!item) return c.body(null, 404);
  const ifMatch = c.req.header('if-match');
  if (ifMatch && ifMatch !== '*' && ifMatch !== item.etag) return c.body(null, 412);
  const r = await s.call('DELETE', `/api/tasks/${item.task.id}`, { opId: opId() });
  if (r.status >= 400) return davError(c, apiStatus(r), message(r));
  await db.delete(caldavItem).where(and(eq(caldavItem.accessId, s.id), eq(caldavItem.taskId, item.task.id)));
  return c.body(null, 204);
}
