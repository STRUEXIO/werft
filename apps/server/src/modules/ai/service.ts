/*
 * F15 (ADR 0294): AI functions – project summary and task suggestions. Only what the requesting person may see is
 * sent (titles, states, dates, assignee names – never descriptions, comments, files or people data), only when the
 * instance has an AI endpoint and the policy "AI" allows it for instance and workspace. Every request is recorded in
 * the audit log without content; nothing is stored.
 */
import { and, asc, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import { findSameTitle } from '@werft/domain';
import { AI_USES, isChatModel, sortModels, type AiModels, type AiModelsListDto, type AiUse } from '@werft/contracts';
import type { AiConfigDto, AiExtractDto, AiReportDto, AiStatusDto, AiSummaryDto, AiTasksDto } from '@werft/contracts';
import { report as projectReport } from '../reports/service.js';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { hit } from '../../platform/ratelimit.js';
import { sql } from 'drizzle-orm';
import { seesTask, stageOf, type Access } from '../access/service.js';
import { getInstance } from '../administration/repository.js';
import { seal, unseal } from '../administration/vault.js';
import { policyAllows, policyMessage } from '../policies/rules.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { AiError, aiConn, applyAi, complete, listModels, normalizeAiBase, type AiConn, type AiKind } from './client.js';

const { task, taskStatus, taskAssignee, user, project, projectMember } = schema;

/* ---------- configuration (instance administration) ---------- */

export async function configDto(actor: SessionUser): Promise<AiConfigDto> {
  requireInstanceAdmin(actor);
  const a = (await getInstance())?.ai ?? null;
  return { configured: !!a, kind: a?.kind ?? null, baseUrl: a?.baseUrl ?? null, model: a?.model ?? null, models: cleanModels(a?.models, a?.model), hasKey: !!a?.keySealed, setAt: a?.setAt ?? null };
}

async function save(actor: SessionUser, opId: string, value: NonNullable<Awaited<ReturnType<typeof getInstance>>>['ai'], kind: string) {
  await runOperation({ scope: 'instance', actorId: actor.id, opId, kind, request: value ? { kind: value.kind, baseUrl: value.baseUrl, model: value.model } : { removed: true } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx.insert(schema.instanceSettings).values({ id: 'instance', name: row?.name ?? config.instanceName, ai: value }).onConflictDoUpdate({ target: schema.instanceSettings.id, set: { ai: value } });
    await tx.execute(sql`select pg_notify('werft_settings', 'changed')`);
    return {};
  }, () => ({}));
  applyAi(value);
}

/** ADR 0330: only models that differ from the default; empty entries fall back to it */
function cleanModels(raw: AiModels | undefined, fallback: string | undefined): AiModels {
  const out: AiModels = {};
  for (const u of AI_USES) {
    const m = raw?.[u]?.trim();
    if (m && m !== fallback) out[u] = m;
  }
  return out;
}

/** Saved only after a successful test request – one per distinct model, so a typo names its model */
export async function setConfig(actor: SessionUser, input: { opId: string; kind: AiKind; baseUrl: string; model: string; models?: AiModels; apiKey?: string | null }) {
  requireInstanceAdmin(actor);
  const baseUrl = normalizeAiBase(input.baseUrl);
  const saved = (await getInstance())?.ai ?? null;
  const key = input.apiKey === '' ? null : (input.apiKey ?? (saved && saved.baseUrl === baseUrl && saved.keySealed ? unseal<string>(saved.keySealed) : null));
  const models = cleanModels(input.models, input.model);
  for (const m of [input.model, ...new Set(Object.values(models))]) {
    const c: AiConn = { kind: input.kind, baseUrl, model: m, key };
    try {
      await complete('Answer with the single word OK.', 'Test', 10, c);
    } catch (e) {
      if (m !== input.model && e instanceof AiError) throw new AiError(e.status as 409 | 502 | 504, `Modell „${m}“: ${e.message}`);
      throw e;
    }
  }
  await save(actor, input.opId, { kind: input.kind, baseUrl, model: input.model, ...(Object.keys(models).length ? { models } : {}), keySealed: key ? seal(key) : null, setAt: new Date().toISOString() }, 'instance.integration.ai');
  return configDto(actor);
}

/** ADR 0331: what models the service offers – for selection in administration without saving anything */
export async function listConfigModels(actor: SessionUser, input: { kind: AiKind; baseUrl: string; apiKey?: string | null }): Promise<AiModelsListDto> {
  requireInstanceAdmin(actor);
  const baseUrl = normalizeAiBase(input.baseUrl);
  const saved = (await getInstance())?.ai ?? null;
  const key = input.apiKey === '' ? null : (input.apiKey ?? (saved && saved.baseUrl === baseUrl && saved.keySealed ? unseal<string>(saved.keySealed) : null));
  const ids = await listModels({ kind: input.kind, baseUrl, key });
  if (!ids) return { models: [], unsupported: true };
  return { models: sortModels(ids.filter(isChatModel)) };
}

export async function removeConfig(actor: SessionUser, opId: string) {
  requireInstanceAdmin(actor);
  await save(actor, opId, null, 'instance.integration.ai.remove');
  return configDto(actor);
}

/* ---------- use ---------- */

export interface AiCtx {
  actor: SessionUser;
  workspaceId: string;
  projectId: string;
  role: string;
  access: Access;
}
export const hostOf = (c: AiConn) => new URL(c.baseUrl).host;

export async function status(ctx: AiCtx): Promise<AiStatusDto> {
  const c = aiConn();
  const on = !!c && ctx.role !== 'guest' && (await policyAllows(ctx.workspaceId, 'ai'));
  const { journalActive } = await import('./journal.js');
  const models = on ? (Object.fromEntries(AI_USES.map((u) => [u, aiConn(u)!.model])) as Record<AiUse, string>) : undefined;
  return { enabled: on, host: on ? hostOf(c!) : null, model: on ? c!.model : null, models, journal: on && (await journalActive(ctx.projectId, ctx.workspaceId)) };
}

export async function gate(ctx: AiCtx, use: AiUse, opts: { skipRateLimit?: boolean } = {}) {
  const c = aiConn(use);
  if (!c) throw notFound();
  await gateAiAccess(ctx, opts);
  return c;
}

export async function gateAiAccess(ctx: AiCtx, opts: { skipRateLimit?: boolean } = {}) {
  if (ctx.role === 'guest') throw notFound();
  if (!(await policyAllows(ctx.workspaceId, 'ai'))) throw forbidden(policyMessage('ai'));
  if (!opts.skipRateLimit) await hit(`ai:${ctx.actor.id}`, 20, 10 * 60_000);
}

/** What the person sees of the project: titles, states, dates, assignee names */
export async function projectFacts(ctx: AiCtx, today: string) {
  const [p] = await db.select({ name: project.name, settings: project.settings }).from(project).where(eq(project.id, ctx.projectId));
  const since = new Date(Date.now() - 14 * 86_400_000);
  const rows = await db
    .select({ id: task.id, areaId: task.areaId, title: task.title, due: task.dueDate, start: task.startDate, completedAt: task.completedAt, milestone: task.milestone, priority: task.priority, status: taskStatus.name, category: taskStatus.category })
    .from(task)
    .innerJoin(taskStatus, eq(taskStatus.id, task.statusId))
    .where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt), or(isNull(task.completedAt), gte(task.completedAt, since))))
    .orderBy(asc(task.dueDate))
    .limit(2000);
  const seen = rows.filter((r) => seesTask(ctx.access, { id: r.id, areaId: r.areaId }));
  const ids = seen.map((r) => r.id);
  const names = new Map<string, string[]>();
  if (ids.length)
    for (const a of await db.select({ taskId: taskAssignee.taskId, name: user.name }).from(taskAssignee).innerJoin(user, eq(user.id, taskAssignee.userId)).where(inArray(taskAssignee.taskId, ids.slice(0, 1000))))
      names.set(a.taskId, [...(names.get(a.taskId) ?? []), a.name]);
  const open = seen.filter((r) => !r.completedAt).slice(0, 150);
  const done = seen.filter((r) => r.completedAt).slice(0, 50);
  const line = (r: (typeof seen)[number]) =>
    `- ${r.title.replace(/\s+/g, ' ').slice(0, 200)} | ${r.status}${r.due ? ` | fällig ${r.due}${!r.completedAt && r.due < today ? ' (überfällig)' : ''}` : ''}${r.milestone ? ' | Meilenstein' : ''}${r.priority === 1 ? ' | hohe Priorität' : ''}${names.get(r.id)?.length ? ` | ${names.get(r.id)!.join(', ')}` : ''}`;
  const s = p?.settings ?? {};
  return [
    `Projekt: ${p?.name ?? ''}`,
    s.purpose ? `Zweck: ${s.purpose}` : '',
    s.phase ? `Phase: ${s.phase}` : '',
    s.startDate || s.endDate ? `Zeitraum: ${s.startDate ?? '?'} bis ${s.endDate ?? '?'}` : '',
    s.health ? `Letzter Projektstatus: ${s.health.kind === 'on_track' ? 'im Plan' : s.health.kind === 'at_risk' ? 'gefährdet' : 'kritisch'}${s.health.note ? ` – ${s.health.note.slice(0, 600)}` : ''}` : '',
    `Heute: ${today}`,
    `Offene Aufgaben (${seen.filter((r) => !r.completedAt).length}, gezeigt ${open.length}):`,
    ...open.map(line),
    `In den letzten 14 Tagen erledigt (${done.length}):`,
    ...done.map(line),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 30_000);
}

export async function summary(ctx: AiCtx, lang: 'de' | 'en'): Promise<AiSummaryDto> {
  const c = await gate(ctx, 'reading');
  const today = new Date().toISOString().slice(0, 10);
  const facts = await projectFacts(ctx, today);
  const system =
    lang === 'de'
      ? 'Du fasst den Stand eines Projekts für die Projektleitung zusammen. Schreibe sachlich, auf Deutsch, höchstens 180 Wörter: 1) Stand in zwei Sätzen, 2) Risiken und Überfälliges, 3) die nächsten Schritte. Erfinde nichts, was nicht in den Daten steht. Keine Überschriften mit #, einfache Absätze und Spiegelstriche.'
      : 'You summarise the state of a project for the project lead. Write factually, in English, at most 180 words: 1) state in two sentences, 2) risks and overdue items, 3) next steps. Do not invent anything not in the data. No # headings, plain paragraphs and dashes.';
  const text = await complete(system, facts, 700, c);
  await audit(db, { action: 'ai.summary', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, chars: facts.length } });
  return { text, model: c.model, host: hostOf(c) };
}

/** Parse "1. title – note" / "- title" / JSON lists into at most 30 suggestions */
export function parseSuggestions(raw: string): { title: string; note: string | null }[] {
  const found = jsonArrayItems(raw);
  if (found) {
    try {
      const out = found.items
        .map((x) => (typeof x === 'string' ? { title: x, note: null } : x && typeof x === 'object' ? { title: String((x as { title?: unknown }).title ?? ''), note: (x as { note?: unknown }).note ? String((x as { note?: unknown }).note) : null } : null))
        .filter((x): x is { title: string; note: string | null } => !!x && !!x.title.trim());
      if (out.length) return out.slice(0, 30).map((x) => ({ title: x.title.trim().slice(0, 200), note: x.note?.trim().slice(0, 500) || null }));
    } catch {
      /* fall back to lines */
    }
  }
  return raw
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    // never show answer syntax as a task (fences, JSON brackets or objects)
    .filter((l) => l.length > 2 && !/^(hier|here|aufgaben|tasks)\b.*:$/i.test(l) && !/^(```|[[\]{}]|\{")/.test(l))
    .slice(0, 30)
    .map((l) => {
      const [title, ...rest] = l.split(/\s+[–—-]\s+/);
      return { title: title!.replace(/\*\*/g, '').trim().slice(0, 200), note: rest.join(' – ').trim().slice(0, 500) || null };
    });
}

export async function suggestTasks(ctx: AiCtx, goal: string, lang: 'de' | 'en'): Promise<AiTasksDto> {
  if (stageOf(ctx.access) !== 'edit') throw forbidden('Aufgaben vorschlagen lassen kann, wer Aufgaben anlegen darf.');
  const c = await gate(ctx, 'planning');
  const [p] = await db.select({ name: project.name }).from(project).where(eq(project.id, ctx.projectId));
  const system =
    lang === 'de'
      ? 'Du schlägst für ein Projekt konkrete, umsetzbare Aufgaben vor (höchstens 20, in sinnvoller Reihenfolge). Antworte nur mit einem JSON-Array von Objekten {"title": "…", "note": "…"}; title kurz (höchstens 80 Zeichen, beginnt mit einem Verb), note optional ein Satz. Deutsch.'
      : 'You suggest concrete, actionable tasks for a project (at most 20, in a sensible order). Answer only with a JSON array of objects {"title": "…", "note": "…"}; title short (at most 80 characters, starts with a verb), note optional one sentence. English.';
  const text = await complete(system, `${lang === 'de' ? 'Projekt' : 'Project'}: ${p?.name ?? ''}\n\n${goal}`, 1500, c);
  const tasks = parseSuggestions(text);
  if (!tasks.length) throw badRequest('Die KI hat keine verwertbaren Vorschläge geliefert – bitte das Ziel genauer beschreiben.');
  await audit(db, { action: 'ai.tasks', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, chars: goal.length, suggestions: tasks.length } });
  return { tasks, model: c.model, host: hostOf(c) };
}

/**
 * The JSON array in an AI answer – also inside a ```json fence, and also when the answer was cut off (long notes hit
 * the answer limit): then the complete objects before the cut are kept and `cut` is set.
 */
export function jsonArrayItems(raw: string): { items: unknown[]; cut: boolean } | null {
  const start = raw.indexOf('[');
  if (start < 0) return null;
  const end = raw.lastIndexOf(']');
  if (end > start) {
    try {
      const xs = JSON.parse(raw.slice(start, end + 1)) as unknown;
      if (Array.isArray(xs)) return { items: xs, cut: false };
    } catch {
      /* cut off or broken – collect the complete elements below */
    }
  }
  const items: unknown[] = [];
  let depth = 0;
  let from = -1;
  let inString = false;
  let escaped = false;
  for (let i = start + 1; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      if (depth === 0) from = i;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) from = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && from >= 0) {
        try {
          items.push(JSON.parse(raw.slice(from, i + 1)));
        } catch {
          /* skip a broken element */
        }
        from = -1;
      }
    } else if (ch === ']' && depth === 0) break;
  }
  return items.length ? { items, cut: true } : null;
}

/** ADR 0309: read {title, note, due, person} from the answer; dates only as real days, people only project members */
export function parseExtracted(raw: string, members: { id: string; name: string }[]): AiExtractDto['tasks'] {
  return parseExtractedFull(raw, members).tasks;
}

export function parseExtractedFull(raw: string, members: { id: string; name: string }[]): { tasks: AiExtractDto['tasks']; cut: boolean } {
  const byName = new Map(members.map((m) => [m.name.trim().toLowerCase(), m]));
  const day = (v: unknown) => {
    const x = typeof v === 'string' ? v.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) return null;
    const d = new Date(`${x}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x ? x : null;
  };
  const found = jsonArrayItems(raw);
  const xs = found?.items ?? [];
  if (!xs.length) return { tasks: parseSuggestions(raw).map((x) => ({ ...x, due: null, assigneeId: null, assigneeName: null })), cut: false };
  const tasks = xs
    .map((x) => {
      if (typeof x === 'string') return { title: x, note: null, due: null, assigneeId: null, assigneeName: null };
      if (!x || typeof x !== 'object') return null;
      const o = x as Record<string, unknown>;
      const m = typeof o.person === 'string' ? byName.get(o.person.trim().toLowerCase()) : undefined;
      return { title: String(o.title ?? ''), note: o.note ? String(o.note) : null, due: day(o.due), assigneeId: m?.id ?? null, assigneeName: m?.name ?? null };
    })
    .filter((x): x is AiExtractDto['tasks'][number] => !!x && !!x.title.trim())
    .slice(0, 60)
    .map((x) => ({ ...x, title: x.title.replace(/\*\*/g, '').trim().slice(0, 200), note: x.note?.trim().slice(0, 500) || null }));
  return { tasks, cut: !!found?.cut };
}

export async function extractTasks(ctx: AiCtx, text: string, lang: 'de' | 'en', source: 'text' | 'intake' = 'text'): Promise<AiExtractDto> {
  if (!aiConn() || ctx.role === 'guest') throw notFound();
  if (stageOf(ctx.access) !== 'edit') throw forbidden('Aufgaben aus Text übernehmen kann, wer Aufgaben anlegen darf.');
  const c = await gate(ctx, 'reading');
  const [p] = await db.select({ name: project.name }).from(project).where(eq(project.id, ctx.projectId));
  // only project members can be suggested (no guests) – their names are what the person sees in the project anyway
  const members = (
    await db.select({ id: user.id, name: user.name, role: projectMember.role }).from(projectMember).innerJoin(user, eq(user.id, projectMember.userId)).where(eq(projectMember.projectId, ctx.projectId)).limit(200)
  ).filter((m) => m.role !== 'guest');
  const today = new Date().toISOString().slice(0, 10);
  const system =
    lang === 'de'
      ? `Du liest einen Text (z. B. eine E-Mail, Notiz oder ein Protokoll) und entnimmst die darin vereinbarten oder geforderten Aufgaben – nur was wirklich im Text steht, nichts dazu erfinden, höchstens 60. Antworte nur mit einem JSON-Array (ohne Codeblock) von Objekten {"title": "…", "note": "…", "due": "JJJJ-MM-TT" oder null, "person": "Name" oder null}. title kurz (höchstens 80 Zeichen, beginnt mit einem Verb); note optional ein kurzer Satz mit dem Zusammenhang (höchstens 150 Zeichen); due nur, wenn im Text ein Termin genannt ist (heute ist ${today}); person nur, wenn der Text die Aufgabe eindeutig jemandem aus dieser Liste zuordnet, mit genau diesem Namen: ${members.map((m) => m.name).join('; ') || '(niemand)'}. Deutsch.`
      : `You read a text (e.g. an email, note or minutes) and take out the tasks agreed or asked for in it – only what is really in the text, invent nothing, at most 60. Answer only with a JSON array (no code block) of objects {"title": "…", "note": "…", "due": "YYYY-MM-DD" or null, "person": "name" or null}. title short (at most 80 characters, starts with a verb); note optional one short sentence of context (at most 150 characters); due only when the text names a date (today is ${today}); person only when the text clearly gives the task to someone on this list, with exactly that name: ${members.map((m) => m.name).join('; ') || '(nobody)'}. English.`;
  const raw = await complete(system, `${lang === 'de' ? 'Projekt' : 'Project'}: ${p?.name ?? ''}\n\n${text}`, 8000, c);
  const parsed = parseExtractedFull(raw, members);
  const tasks = await markExisting(ctx, parsed.tasks);
  if (!tasks.length) throw badRequest('Im Text wurden keine Aufgaben gefunden.');
  await audit(db, { action: 'ai.extract', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, chars: text.length, suggestions: tasks.length, ...(source === 'intake' ? { source } : {}) } });
  return { tasks, model: c.model, host: hostOf(c), ...(parsed.cut ? { cut: true } : {}) };
}

/**
 * ADR 0369: mark suggestions whose title matches a task in the project – compared in Werft, no project data goes to the
 * AI. Only tasks the person can see count (private and hidden areas stay out).
 */
export async function markExisting(ctx: AiCtx, tasks: AiExtractDto['tasks']): Promise<AiExtractDto['tasks']> {
  if (!tasks.length) return tasks;
  const rows = await db
    .select({ id: task.id, title: task.title, areaId: task.areaId, completedAt: task.completedAt })
    .from(task)
    .where(and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt)))
    .orderBy(desc(task.updatedAt))
    .limit(5000);
  const visible = rows.filter((r) => seesTask(ctx.access, r)).map((r) => ({ id: r.id, title: r.title, done: !!r.completedAt }));
  return tasks.map((x) => {
    const hit = findSameTitle(x.title, visible);
    return { ...x, existing: hit ? { id: hit.id, title: hit.title, done: hit.done } : null };
  });
}

/** Status report facts beyond the tasks: milestones, decisions, risks, goals, coming events – never budget */
async function reportFacts(ctx: AiCtx) {
  const r = await projectReport({ ...ctx } as Parameters<typeof projectReport>[0]);
  const lines = [
    `Aufgaben gesamt: ${r.tasks.open} offen, ${r.tasks.done} erledigt, ${r.tasks.overdue} überfällig`,
    r.milestones.length ? `Meilensteine:\n${r.milestones.map((m) => `- ${m.title} | ${m.due ?? 'ohne Termin'}${m.done ? ' | erreicht' : ''}${m.deltaDays ? ` | ${m.deltaDays > 0 ? '+' : ''}${m.deltaDays} Tage gegenüber Basisplan` : ''}`).join('\n')}` : '',
    r.decisions.open.length ? `Offene Entscheidungen:\n${r.decisions.open.map((d) => `- ${d.title}${d.due ? ` | bis ${d.due}` : ''}`).join('\n')}` : '',
    r.decisions.decided.length ? `Entschieden:\n${r.decisions.decided.slice(0, 10).map((d) => `- ${d.title}`).join('\n')}` : '',
    r.approvalsPending ? `Ausstehende Freigaben: ${r.approvalsPending}` : '',
    r.risks.length ? `Risiken:\n${r.risks.map((x) => `- ${x.title} | Wahrscheinlichkeit ${x.probability}/5, Auswirkung ${x.severity}/5 | ${x.state}`).join('\n')}` : '',
    r.goals.length ? `Ziele:\n${r.goals.map((g) => `- ${g.title} | aktuell ${g.current ?? '?'} von ${g.target ?? '?'}${g.unit ? ` ${g.unit}` : ''} | ${g.state}`).join('\n')}` : '',
    r.events.length ? `Kommende Termine:\n${r.events.slice(0, 10).map((e) => `- ${e.title} | ${e.startDay}`).join('\n')}` : '',
  ];
  return lines.filter(Boolean).join('\n').slice(0, 10_000);
}

/** {"health": …, "note": …, "report": …} – tolerant: without JSON the whole answer is the report */
export function parseReport(raw: string): { health: AiReportDto['health']; note: string | null; text: string } {
  const m = raw.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const o = JSON.parse(m[0]) as { health?: string; note?: string; report?: string };
      const health = o.health === 'on_track' || o.health === 'at_risk' || o.health === 'critical' ? o.health : null;
      if (o.report && o.report.trim()) return { health, note: o.note?.trim().slice(0, 280) || null, text: o.report.trim().slice(0, 8000) };
    } catch {
      /* plain text */
    }
  }
  return { health: null, note: null, text: raw.trim().slice(0, 8000) };
}

export async function draftReport(ctx: AiCtx, lang: 'de' | 'en', opts: { skipRateLimit?: boolean } = {}): Promise<AiReportDto> {
  const c = await gate(ctx, 'planning', opts);
  const today = new Date().toISOString().slice(0, 10);
  const facts = `${await projectFacts(ctx, today)}\n\n${await reportFacts(ctx)}`.slice(0, 40_000);
  const system =
    lang === 'de'
      ? 'Du entwirfst den wöchentlichen Statusbericht eines Projekts für Auftraggeber und Leitung. Antworte nur mit JSON: {"health": "on_track" | "at_risk" | "critical", "note": "ein Satz, höchstens 200 Zeichen", "report": "der Bericht"}. Der Bericht auf Deutsch, sachlich, höchstens 300 Wörter, mit den Abschnitten „Stand“, „Erledigt seit letzter Woche“, „Nächste Schritte“, „Risiken und Entscheidungen“ (Abschnittstitel als eigene Zeile, Inhalte als Spiegelstriche). Nur was in den Daten steht; nichts erfinden.'
      : 'You draft the weekly status report of a project for sponsors and management. Answer only with JSON: {"health": "on_track" | "at_risk" | "critical", "note": "one sentence, at most 200 characters", "report": "the report"}. The report in English, factual, at most 300 words, with the sections "Status", "Done since last week", "Next steps", "Risks and decisions" (section titles on their own line, contents as dashes). Only what is in the data; invent nothing.';
  const raw = await complete(system, facts, 1400, c);
  const r = parseReport(raw);
  await audit(db, { action: 'ai.report', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, chars: facts.length } });
  return { ...r, model: c.model, host: hostOf(c) };
}
