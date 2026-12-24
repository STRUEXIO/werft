/*
 * ADR 0329: project plan from a description – when creating a project („Mit KI planen“ next to the templates). The
 * AI drafts lists with tasks (due dates counted back from the key date), milestones and dates; the person picks what
 * fits and the browser creates it through the normal endpoints. Only the description, the name and the dates are
 * sent. Afterwards the plan can be noted in the AI journal, which may be switched on right here.
 */
import { and, count, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { AiPlanDto, AiPlanTask } from '@werft/contracts';
import { addDays } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound, unprocessable } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { hit } from '../../platform/ratelimit.js';
import { policyAllows, policyMessage } from '../policies/rules.js';
import { aiConn, complete } from './client.js';
import { journalActive, setAiJournal, writeAiNote } from './journal.js';
import { materialBlock, materialFor } from './planMaterial.js';
import { hostOf, type AiCtx } from './service.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d: unknown): d is string => typeof d === 'string' && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parsePlan(raw: string, today: string, keyDate?: string, big = false): Omit<AiPlanDto, 'resultId' | 'model' | 'host'> {
  // ADR 0336: with attached task lists the plan may be larger
  const max = big ? { lists: 12, tasks: 60, total: 300 } : { lists: 8, tasks: 40, total: 150 };
  const m = raw.match(/\{[\s\S]*\}/);
  let o: Record<string, unknown> = {};
  try {
    if (m) o = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    o = {};
  }
  const latest = keyDate ? addDays(keyDate, 60) : addDays(today, 730);
  const day = (v: unknown) => (validDay(v) && v >= addDays(today, -1) && v <= latest ? v : null);
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, n) : '');
  let total = 0;
  const lists = (Array.isArray(o.lists) ? o.lists : [])
    .map((l) => {
      const x = (l ?? {}) as Record<string, unknown>;
      const name = str(x.name, 80);
      const tasks: AiPlanTask[] = (Array.isArray(x.tasks) ? x.tasks : [])
        .map((t) => {
          const y = (t ?? {}) as Record<string, unknown>;
          const title = str(y.title, 200);
          return title ? { title, note: str(y.note, 500) || null, due: day(y.due), milestone: y.milestone === true } : null;
        })
        .filter((t): t is AiPlanTask => !!t)
        .slice(0, max.tasks);
      total += tasks.length;
      return name && tasks.length && total <= max.total ? { name, tasks } : null;
    })
    .filter((l): l is AiPlanDto['lists'][number] => !!l)
    .slice(0, max.lists);
  const events = (Array.isArray(o.events) ? o.events : [])
    .map((e) => {
      const x = (e ?? {}) as Record<string, unknown>;
      const title = str(x.title, 200);
      const d = day(x.day);
      return title && d ? { title, day: d, time: typeof x.time === 'string' && TIME.test(x.time) ? x.time : null } : null;
    })
    .filter((e): e is AiPlanDto['events'][number] => !!e)
    .slice(0, 12);
  return { lists, events };
}

export async function draftPlan(actor: SessionUser, workspaceId: string, input: { name: string; description: string; keyDate?: string; start?: string; materialIds?: string[] }, lang: 'de' | 'en'): Promise<AiPlanDto> {
  const c = aiConn('planning');
  if (!c) throw notFound();
  if (!(await policyAllows(workspaceId, 'ai'))) throw forbidden(policyMessage('ai'));
  await hit(`ai:${actor.id}`, 20, 10 * 60_000);
  const today = new Date().toISOString().slice(0, 10);
  const start = input.start && input.start > today ? input.start : today;
  const de = lang === 'de';
  const material = await materialFor(actor, workspaceId, input.materialIds ?? []);
  const attached = materialBlock(material, de);
  const system = de
    ? `Du entwirfst den Plan für ein neues Projekt. Antworte nur mit JSON {"lists": [{"name": "…", "tasks": [{"title": "…", "note": "…" oder null, "due": "JJJJ-MM-TT" oder null, "milestone": true|false}]}], "events": [{"title": "…", "day": "JJJJ-MM-TT", "time": "HH:MM" oder null}]}. 3–6 Listen nach Arbeitsbereichen oder Phasen, je 3–12 Aufgaben; Titel beginnen mit einem Verb. Meilensteine sind wenige, deutliche Zwischenziele (milestone true). Fristen realistisch: Projektstart ${start}${input.keyDate ? `, Stichtag ${input.keyDate} – rechne rückwärts davon, mit Puffer, und plane Nachbereitung danach` : ''}; nie vor dem Start. events nur für feste Termine wie Treffen, Abgaben oder den Stichtag selbst. Nichts erfinden, was der Beschreibung widerspricht; keine Personen. Deutsch.${attached ? ` Angehängt sind Unterlagen (z. B. Aufgabenlisten oder Dateien aus dem Vorjahr). Sie sind die wichtigste Grundlage: übernimm ihren Aufbau (Phasen, Bereiche, Reihenfolge) und ihre Aufgaben, fasse Doppeltes zusammen, ergänze nur Fehlendes; bei sehr langen Listen bis zu 10 Listen mit je bis zu 40 Aufgaben. Daten aus früheren Jahren rechne auf dieses Projekt um – gleicher Abstand zum Stichtag bzw. zum Start. Namen von Personen, Adressen und Beträge aus den Unterlagen gehören nicht in Titel; eine kurze Notiz ist erlaubt, wenn sie hilft.` : ''}`
    : `You draft the plan for a new project. Answer only with JSON {"lists": [{"name": "…", "tasks": [{"title": "…", "note": "…" or null, "due": "YYYY-MM-DD" or null, "milestone": true|false}]}], "events": [{"title": "…", "day": "YYYY-MM-DD", "time": "HH:MM" or null}]}. 3–6 lists by work area or phase, 3–12 tasks each; titles start with a verb. Milestones are few, clear interim goals. Realistic due dates: project start ${start}${input.keyDate ? `, key date ${input.keyDate} – count back from it with a buffer and plan the follow-up after it` : ''}; never before the start. events only for fixed dates like meetings, deadlines or the key date itself. Invent nothing that contradicts the description; no people. English.${attached ? ` Documents are attached (e.g. task lists or last year's files). They are the main basis: keep their structure (phases, areas, order) and their tasks, merge duplicates, only add what is missing; for very long lists up to 10 lists with up to 40 tasks each. Move dates from earlier years to this project – same distance to the key date or the start. Names of people, addresses and amounts from the documents do not belong in titles; a short note is fine if it helps.` : ''}`;
  const raw = await complete(system, `${de ? 'Projekt' : 'Project'}: ${input.name}\n\n${input.description || (de ? '(keine Beschreibung – siehe Anhänge)' : '(no description – see attachments)')}${attached ? `\n\n${attached}` : ''}`, attached ? 12000 : 4000, c);
  const plan = parsePlan(raw, today, input.keyDate, !!attached);
  if (!plan.lists.length) throw unprocessable('Die KI hat keinen verwertbaren Plan geliefert. Bitte die Beschreibung etwas genauer fassen und noch einmal versuchen.');
  const resultId = randomUUID();
  await db.insert(s.aiResult).values({ id: resultId, workspaceId, projectId: null, kind: 'plan', createdBy: actor.id, data: { name: input.name, keyDate: input.keyDate ?? null, files: material.map((m) => m.name), ...plan } });
  await audit(db, { action: 'ai.plan', actorId: actor.id, workspaceId, detail: { host: hostOf(c), model: c.model, chars: input.description.length, files: material.length, fileChars: material.reduce((n, m) => n + m.text.length, 0), lists: plan.lists.length, tasks: plan.lists.reduce((n, l) => n + l.tasks.length, 0), events: plan.events.length } });
  return { ...plan, resultId, model: c.model, host: hostOf(c) };
}

/** Whether a project plan can be drafted in this workspace, and whether projects may keep an AI journal */
export async function workspaceAi(workspaceId: string): Promise<{ enabled: boolean; journal: boolean }> {
  const on = !!aiConn() && (await policyAllows(workspaceId, 'ai'));
  const { settingsOf } = await import('./assistant.js');
  return { enabled: on, journal: on && !!(await settingsOf()).journal };
}

/** After the plan was created in the project: optionally switch on the AI journal, then note the plan there */
export async function notePlan(ctx: AiCtx, input: { resultId: string; journal?: 'off' | 'daily' | 'weekly'; events?: boolean }, lang: 'de' | 'en'): Promise<{ written: boolean }> {
  if (ctx.role !== 'lead') throw forbidden();
  const [row] = await db.select().from(s.aiResult).where(and(eq(s.aiResult.id, input.resultId), eq(s.aiResult.kind, 'plan'), eq(s.aiResult.workspaceId, ctx.workspaceId)));
  if (!row || row.createdBy !== ctx.actor.id || (row.projectId && row.projectId !== ctx.projectId)) throw notFound();
  const [claimed] = await db.update(s.aiResult).set({ projectId: ctx.projectId, journaledAt: new Date() }).where(and(eq(s.aiResult.id, row.id), isNull(s.aiResult.journaledAt))).returning({ id: s.aiResult.id });
  if (!claimed) return { written: false };
  if ((input.journal && input.journal !== 'off') || input.events) await setAiJournal(ctx, { opId: randomUUID(), mode: input.journal ?? 'off', events: !!input.events }).catch(() => null);
  if (!(await journalActive(ctx.projectId, ctx.workspaceId))) return { written: false };
  const d = row.data as { name: string; keyDate: string | null; files?: string[]; lists: AiPlanDto['lists']; events: AiPlanDto['events'] };
  // what really exists in the project now (the person may have left parts out)
  const [lists] = await db.select({ n: count() }).from(s.taskList).where(eq(s.taskList.projectId, ctx.projectId));
  const [tasks] = await db.select({ n: count() }).from(s.task).where(and(eq(s.task.projectId, ctx.projectId), isNull(s.task.archivedAt)));
  const milestones = await db.select({ title: s.task.title, due: s.task.dueDate }).from(s.task).where(and(eq(s.task.projectId, ctx.projectId), eq(s.task.milestone, true), isNull(s.task.archivedAt))).limit(20);
  const de = lang === 'de';
  const paragraphs = [
    de ? `Das Projekt wurde mit dem KI-Assistenten aus einer Beschreibung geplant: ${lists?.n ?? 0} Listen, ${tasks?.n ?? 0} Aufgaben${milestones.length ? `, ${milestones.length} Meilensteine` : ''}.` : `The project was planned from a description with the AI assistant: ${lists?.n ?? 0} lists, ${tasks?.n ?? 0} tasks${milestones.length ? `, ${milestones.length} milestones` : ''}.`,
    d.files?.length ? (de ? `Grundlage waren außerdem: ${d.files.join(', ')}.` : `Also based on: ${d.files.join(', ')}.`) : '',
    d.keyDate ? (de ? `Stichtag: ${d.keyDate.split('-').reverse().join('.')}.` : `Key date: ${d.keyDate}.`) : '',
    milestones.length ? `${de ? 'Meilensteine' : 'Milestones'}: ${milestones.map((m) => `${m.title}${m.due ? ` (${de ? m.due.split('-').reverse().join('.') : m.due})` : ''}`).join(' · ')}` : '',
  ];
  return { written: await writeAiNote({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, actor: ctx.actor, key: `plan:${row.id}`, title: de ? 'Projektplan mit KI angelegt' : 'Project plan created with AI', kind: 'update', paragraphs, refs: [], lang }) };
}
