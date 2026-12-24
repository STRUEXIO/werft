/*
 * ADR 0274: MCP server for AI agents (Claude, ChatGPT, Cursor …) – Streamable HTTP, stateless JSON-RPC at `/mcp`.
 * Sign-in only with a personal API access (`Authorization: Bearer werft_…`, ADR 0095): the agent sees and may exactly
 * what the person sees and may. Every tool calls the existing API routes of this app with the same access, so
 * permissions, validation, operations (opId, versions), events and history are the ones of the user interface.
 * Read-only accesses get only reading tools. There is no tool that deletes, archives, shares or changes settings.
 */
import { clientIp } from '../../platform/request.js';
import { randomBytes } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { config } from '../../app/config.js';
import { tokenUser } from '../integrations/tokens.js';

export const MCP_PROTOCOL = '2025-06-18';
const SUPPORTED = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);

type Json = Record<string, unknown>;
type Call = (method: string, path: string, body?: Json) => Promise<{ status: number; data: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Tool {
  name: string;
  title: string;
  description: string;
  write: boolean;
  inputSchema: Json;
  run: (args: Json, call: Call) => Promise<unknown>;
}

class ToolError extends Error {}
const opId = () => randomBytes(16).toString('hex');
const str = (v: unknown, name: string, max = 1000): string => {
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`„${name}“ fehlt.`);
  return v.trim().slice(0, max);
};
const opt = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const day = (v: unknown, name: string): string | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ToolError(`„${name}“ muss JJJJ-MM-TT sein.`);
  return v;
};
const ok = async (r: { status: number; data: any }) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (r.status >= 400) throw new ToolError(typeof r.data?.message === 'string' ? r.data.message : `Fehler ${r.status}`);
  return r.data;
};
const link = (projectId: string, taskId?: string) => `${config.publicUrl}/p/${projectId}${taskId ? `?aufgabe=${taskId}` : ''}`;
const PRIORITY: Record<number, string> = { 1: 'dringend', 2: 'hoch', 3: 'mittel', 4: 'niedrig' };
const PRIO_IN: Record<string, number> = { dringend: 1, urgent: 1, hoch: 2, high: 2, mittel: 3, medium: 3, niedrig: 4, low: 4 };

/** A task as agents read it: no internal positions or counters, statuses and people by name */
function taskOut(t: any, snap?: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const status = snap?.statuses?.find((s: { id: string }) => s.id === t.statusId);
  const names = (ids: string[]) => ids.map((id) => snap?.members?.find((m: { userId: string }) => m.userId === id)?.name ?? id);
  return {
    id: t.id,
    key: t.key ?? (snap?.project?.key && t.number ? `${snap.project.key}-${t.number}` : undefined),
    title: t.title,
    status: status?.name ?? t.statusId,
    done: !!t.completedAt,
    dueDate: t.dueDate ?? null,
    startDate: t.startDate ?? null,
    priority: t.priority ? PRIORITY[t.priority] : null,
    assignees: names(t.assigneeIds ?? []),
    labels: (t.labelIds ?? []).map((id: string) => snap?.labels?.find((l: { id: string }) => l.id === id)?.name ?? id),
    description: t.description ?? null,
    comments: t.commentCount ?? 0,
    attachments: t.attachmentCount ?? 0,
    version: t.version,
    url: link(t.projectId, t.id),
  };
}

async function resolveTask(call: Call, ref: string) {
  let id = ref;
  if (!/^[0-9a-f-]{36}$/i.test(ref)) {
    const k = await ok(await call('GET', `/api/keys/${encodeURIComponent(ref)}`));
    id = k.taskId;
  }
  return ok(await call('GET', `/api/tasks/${id}`));
}

const projectId = { type: 'string', description: 'Projekt-ID (aus list_projects)' };
const taskRef = { type: 'string', description: 'Aufgaben-ID oder Schlüssel wie KURS-42' };

export const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    title: 'Projekte auflisten',
    description: 'Alle Projekte, in denen die Person Mitglied ist, je Arbeitsgruppe – mit offenen, erledigten und überfälligen Aufgaben.',
    write: false,
    inputSchema: { type: 'object', properties: { archived: { type: 'boolean', description: 'archivierte statt aktiver Projekte' } } },
    async run(a, call) {
      const me = await ok(await call('GET', '/api/me'));
      const out = [];
      for (const ws of me.workspaces as { id: string; name: string }[]) {
        const r = await ok(await call('GET', `/api/workspaces/${ws.id}/projects${a.archived === true ? '?archived=1' : ''}`));
        for (const p of r.items) out.push({ id: p.id, key: p.key, name: p.name, workspace: ws.name, openTasks: p.openTasks, doneTasks: p.doneTasks, overdueTasks: p.overdueTasks, nextMilestone: p.nextMilestone?.title ?? null, url: link(p.id) });
      }
      return { projects: out };
    },
  },
  {
    name: 'get_project',
    title: 'Projekt lesen',
    description: 'Aufbau eines Projekts: Listen, Status (Board-Spalten), Labels und Mitglieder – nötig, um Aufgaben anzulegen oder zu verschieben.',
    write: false,
    inputSchema: { type: 'object', properties: { projectId }, required: ['projectId'] },
    async run(a, call) {
      const s = await ok(await call('GET', `/api/projects/${str(a.projectId, 'projectId', 64)}/snapshot`));
      return {
        id: s.project.id,
        key: s.project.key,
        name: s.project.name,
        lists: s.lists.map((l: { id: string; name: string | null }) => ({ id: l.id, name: l.name ?? 'Aufgaben' })),
        statuses: s.statuses.map((x: { id: string; name: string; category: string; listId?: string | null }) => ({ id: x.id, name: x.name, category: x.category, listId: x.listId ?? null })),
        labels: s.labels.map((l: { id: string; name: string }) => ({ id: l.id, name: l.name })),
        members: s.members.map((m: { userId: string; name: string; email: string; role: string }) => ({ userId: m.userId, name: m.name, email: m.email, role: m.role })),
        url: link(s.project.id),
      };
    },
  },
  {
    name: 'list_tasks',
    title: 'Aufgaben auflisten',
    description: 'Aufgaben eines Projekts (offen oder erledigt), optional nur einer Liste oder nur mir zugewiesene, höchstens 200.',
    write: false,
    inputSchema: {
      type: 'object',
      properties: { projectId, state: { type: 'string', enum: ['open', 'done'] }, listId: { type: 'string' }, mine: { type: 'boolean', description: 'nur mir zugewiesene' }, limit: { type: 'integer', minimum: 1, maximum: 200 } },
      required: ['projectId'],
    },
    async run(a, call) {
      const pid = str(a.projectId, 'projectId', 64);
      const snap = await ok(await call('GET', `/api/projects/${pid}/snapshot`));
      const limit = Math.min(200, Math.max(1, Number(a.limit) || 100));
      const qs = new URLSearchParams({ state: a.state === 'done' ? 'done' : 'open', limit: String(a.mine ? 500 : limit) });
      if (opt(a.listId)) qs.set('list', opt(a.listId)!);
      const page = await ok(await call('GET', `/api/projects/${pid}/tasks?${qs}`));
      const me = a.mine ? (await ok(await call('GET', '/api/me'))).user.id : null;
      const items = (page.items as { assigneeIds: string[] }[]).filter((t) => !me || t.assigneeIds.includes(me)).slice(0, limit);
      return { tasks: items.map((t) => taskOut(t, snap)), more: !!page.next || page.items.length > items.length };
    },
  },
  {
    name: 'get_task',
    title: 'Aufgabe lesen',
    description: 'Eine Aufgabe mit Beschreibung, Checkliste und den letzten Kommentaren.',
    write: false,
    inputSchema: { type: 'object', properties: { task: taskRef }, required: ['task'] },
    async run(a, call) {
      const t = await resolveTask(call, str(a.task, 'task', 64));
      const snap = await ok(await call('GET', `/api/projects/${t.projectId}/snapshot`));
      const checklist = await ok(await call('GET', `/api/tasks/${t.id}/checklist`));
      const comments = await ok(await call('GET', `/api/tasks/${t.id}/comments`));
      const items = (checklist.items ?? checklist) as { text: string; done: boolean }[];
      const list = (comments.items ?? comments) as { authorName?: string; body: string; createdAt: string }[];
      return {
        ...taskOut(t, snap),
        checklist: items.map((i) => ({ text: i.text, done: i.done })),
        comments: list.slice(-20).map((c) => ({ author: c.authorName ?? null, at: c.createdAt, text: c.body })),
      };
    },
  },
  {
    name: 'search',
    title: 'Suchen',
    description: 'Volltextsuche über Projekte, Aufgaben, Dateien, Notizen, Themen, Journal, Termine und Kontakte, optional in einem Projekt.',
    write: false,
    inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 2 }, projectId }, required: ['query'] },
    async run(a, call) {
      const qs = new URLSearchParams({ q: str(a.query, 'query', 100) });
      if (opt(a.projectId)) qs.set('project', opt(a.projectId)!);
      return ok(await call('GET', `/api/search?${qs}`));
    },
  },
  {
    name: 'my_day',
    title: 'Mein Tag',
    description: 'Meine offenen Aufgaben über alle Projekte (zugewiesen oder vorgemerkt), heute Erledigtes und ungelesene Erwähnungen.',
    write: false,
    inputSchema: { type: 'object', properties: {} },
    async run(_a, call) {
      const d = await ok(await call('GET', `/api/me/day?tz=${encodeURIComponent(config.timeZone)}`));
      const project = (id: string) => d.projects.find((p: { id: string }) => p.id === id)?.name ?? null;
      return {
        open: d.items.map((t: any) => ({ id: t.id, title: t.title, project: project(t.projectId), dueDate: t.dueDate ?? null, url: link(t.projectId, t.id) })), // eslint-disable-line @typescript-eslint/no-explicit-any
        doneToday: d.doneToday.map((t: { title: string }) => t.title),
        unreadMentions: d.mentions.length,
      };
    },
  },
  {
    name: 'create_task',
    title: 'Aufgabe anlegen',
    description: 'Neue Aufgabe in einem Projekt. Zuständige als E-Mail oder Name eines Projektmitglieds; Status und Liste als Name oder ID (sonst Standard).',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        projectId,
        title: { type: 'string', maxLength: 500 },
        description: { type: 'string', maxLength: 20000 },
        dueDate: { type: 'string', description: 'JJJJ-MM-TT' },
        startDate: { type: 'string', description: 'JJJJ-MM-TT' },
        priority: { type: 'string', enum: ['dringend', 'hoch', 'mittel', 'niedrig'] },
        assignees: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        list: { type: 'string' },
        status: { type: 'string' },
      },
      required: ['projectId', 'title'],
    },
    async run(a, call) {
      const pid = str(a.projectId, 'projectId', 64);
      const snap = await ok(await call('GET', `/api/projects/${pid}/snapshot`));
      const pick = <T extends { id: string; name: string | null }>(xs: T[], v: unknown, what: string) => {
        const s = opt(v);
        if (!s) return undefined;
        const hit = xs.find((x) => x.id === s || (x.name ?? 'Aufgaben').toLowerCase() === s.toLowerCase());
        if (!hit) throw new ToolError(`${what} „${s}“ gibt es in diesem Projekt nicht.`);
        return hit.id;
      };
      const people = ((a.assignees as unknown[]) ?? []).map((v) => {
        const s = String(v).trim().toLowerCase();
        const m = snap.members.find((x: { userId: string; email: string; name: string; role: string }) => x.role !== 'guest' && (x.userId === s || x.email.toLowerCase() === s || x.name.toLowerCase() === s));
        if (!m) throw new ToolError(`„${v}“ ist kein Mitglied dieses Projekts.`);
        return m.userId as string;
      });
      const priority = opt(a.priority) ? PRIO_IN[opt(a.priority)!.toLowerCase()] : undefined;
      const body: Json = { opId: opId(), title: str(a.title, 'title', 500) };
      const listId = pick(snap.lists, a.list, 'Die Liste');
      const statusId = pick(snap.statuses, a.status, 'Den Status');
      if (listId) body.listId = listId;
      if (statusId) body.statusId = statusId;
      const due = day(a.dueDate, 'dueDate');
      if (due) body.dueDate = due;
      if (people.length) body.assigneeIds = [...new Set(people)];
      if (priority) body.priority = priority;
      let t = await ok(await call('POST', `/api/projects/${pid}/tasks`, body));
      const start = day(a.startDate, 'startDate');
      if (opt(a.description) || start) {
        const patch: Json = {};
        if (opt(a.description)) patch.description = String(a.description).slice(0, 20000);
        if (start) patch.startDate = start;
        t = await ok(await call('PATCH', `/api/tasks/${t.id}`, { opId: opId(), expectedVersion: t.version, patch }));
      }
      return taskOut(t, snap);
    },
  },
  {
    name: 'update_task',
    title: 'Aufgabe ändern',
    description: 'Titel, Beschreibung, Termine, Priorität, Status oder Erledigt ändern. Ohne expectedVersion gilt der aktuelle Stand; mit Version wird bei zwischenzeitlicher Änderung abgelehnt.',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        task: taskRef,
        expectedVersion: { type: 'integer' },
        title: { type: 'string', maxLength: 500 },
        description: { type: 'string', maxLength: 20000 },
        dueDate: { type: ['string', 'null'] },
        startDate: { type: ['string', 'null'] },
        priority: { type: ['string', 'null'], enum: ['dringend', 'hoch', 'mittel', 'niedrig', null] },
        status: { type: 'string', description: 'Name oder ID' },
        done: { type: 'boolean' },
      },
      required: ['task'],
    },
    async run(a, call) {
      const t = await resolveTask(call, str(a.task, 'task', 64));
      const snap = await ok(await call('GET', `/api/projects/${t.projectId}/snapshot`));
      const patch: Json = {};
      if (opt(a.title)) patch.title = str(a.title, 'title', 500);
      if (typeof a.description === 'string') patch.description = a.description.slice(0, 20000) || null;
      const due = day(a.dueDate, 'dueDate');
      if (due !== undefined) patch.dueDate = due;
      const start = day(a.startDate, 'startDate');
      if (start !== undefined) patch.startDate = start;
      if (a.priority === null) patch.priority = null;
      else if (opt(a.priority)) {
        const p = PRIO_IN[opt(a.priority)!.toLowerCase()];
        if (!p) throw new ToolError('Priorität: dringend, hoch, mittel oder niedrig.');
        patch.priority = p;
      }
      if (opt(a.status)) {
        const s = opt(a.status)!.toLowerCase();
        const hit = snap.statuses.find((x: { id: string; name: string; listId?: string | null }) => (x.id === s || x.name.toLowerCase() === s) && (x.listId ?? null) === (snap.lists.find((l: { id: string; ownWorkflow?: boolean }) => l.id === t.listId)?.ownWorkflow ? t.listId : null));
        if (!hit) throw new ToolError(`Den Status „${a.status}“ gibt es für diese Aufgabe nicht.`);
        patch.statusId = hit.id;
      }
      if (typeof a.done === 'boolean') patch.completed = a.done;
      if (!Object.keys(patch).length) throw new ToolError('Nichts zu ändern.');
      const version = typeof a.expectedVersion === 'number' ? a.expectedVersion : t.version;
      return taskOut(await ok(await call('PATCH', `/api/tasks/${t.id}`, { opId: opId(), expectedVersion: version, patch })), snap);
    },
  },
  {
    name: 'add_comment',
    title: 'Kommentar schreiben',
    description: 'Kommentar an einer Aufgabe (Text; erscheint unter dem Namen der Person, deren API-Zugang benutzt wird).',
    write: true,
    inputSchema: { type: 'object', properties: { task: taskRef, text: { type: 'string', maxLength: 10000 } }, required: ['task', 'text'] },
    async run(a, call) {
      const t = await resolveTask(call, str(a.task, 'task', 64));
      const c = await ok(await call('POST', `/api/tasks/${t.id}/comments`, { opId: opId(), body: str(a.text, 'text', 10000) }));
      return { id: c.id, task: t.id, url: link(t.projectId, t.id) };
    },
  },
  {
    name: 'add_checklist_item',
    title: 'Checklistenpunkt hinzufügen',
    description: 'Punkt am Ende der Checkliste einer Aufgabe.',
    write: true,
    inputSchema: { type: 'object', properties: { task: taskRef, text: { type: 'string', maxLength: 1000 } }, required: ['task', 'text'] },
    async run(a, call) {
      const t = await resolveTask(call, str(a.task, 'task', 64));
      const i = await ok(await call('POST', `/api/tasks/${t.id}/checklist`, { opId: opId(), text: str(a.text, 'text', 1000) }));
      return { id: i.id ?? i.item?.id, task: t.id, url: link(t.projectId, t.id) };
    },
  },
];

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export function mcpHandler(app: Hono<any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return async (c: Context) => {
    const auth = c.req.header('authorization') ?? '';
    const secret = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? '';
    const who = secret ? await tokenUser(secret) : null;
    if (!who) {
      c.header('WWW-Authenticate', 'Bearer realm="werft", error="invalid_token"');
      return c.json(rpcError(null, -32001, 'Anmeldung mit einem Werft-API-Zugang nötig (Profil › API-Zugänge).'), 401);
    }
    let msg: { jsonrpc?: string; id?: unknown; method?: string; params?: Json };
    try {
      msg = await c.req.json();
    } catch {
      return c.json(rpcError(null, -32700, 'Parse error'), 400);
    }
    if (Array.isArray(msg) || !msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return c.json(rpcError(msg?.id, -32600, 'Invalid request'), 400);
    // notifications (no id) are accepted without a body
    if (msg.id === undefined) return c.body(null, 202);
    const tools = TOOLS.filter((t) => !t.write || who.token.scope === 'write');
    const lang = who.user.language ?? 'de';
    // ADR 0281: the audit log keeps the address of the agent, not of this internal call
    const outerIp = clientIp(c.req.raw.headers, (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress);
    const call: Call = async (method, path, body) => {
      const r = await app.request(path, {
        method,
        headers: { authorization: `Bearer ${secret}`, 'accept-language': lang, 'x-werft-via': 'mcp', ...(outerIp ? { 'x-forwarded-for': outerIp } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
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
    const reply = (result: unknown) => c.json({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize': {
        const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : MCP_PROTOCOL;
        return reply({
          protocolVersion: SUPPORTED.has(asked) ? asked : MCP_PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'werft', title: 'Werft', version: config.version },
          instructions: `Werft-Projektmanagement für ${who.user.name}. Erst list_projects bzw. get_project lesen, dann Aufgaben anlegen oder ändern. Löschen ist nicht möglich.${who.token.scope === 'read' ? ' Dieser Zugang darf nur lesen.' : ''}`,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({
          tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !t.write, openWorldHint: false } })),
        });
      case 'tools/call': {
        const name = msg.params?.name;
        const tool = tools.find((t) => t.name === name);
        if (!tool) return c.json(rpcError(msg.id, -32602, TOOLS.some((t) => t.name === name) ? 'Dieser API-Zugang darf nur lesen.' : `Unbekanntes Werkzeug: ${String(name)}`));
        const args = (msg.params?.arguments ?? {}) as Json;
        if (typeof args !== 'object' || Array.isArray(args)) return c.json(rpcError(msg.id, -32602, 'arguments muss ein Objekt sein.'));
        try {
          const out = await tool.run(args, call);
          return reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out as Json, isError: false });
        } catch (e) {
          if (e instanceof ToolError) return reply({ content: [{ type: 'text', text: e.message }], isError: true });
          throw e;
        }
      }
      default:
        return c.json(rpcError(msg.id, -32601, `Method not found: ${msg.method}`));
    }
  };
}
