import { eq } from 'drizzle-orm';
import type { AiMinutesDto } from '@werft/contracts';
import { badRequest, forbidden } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema } from '../../platform/db/index.js';
import { seesTool, stageOf, type Access } from '../access/service.js';
import { notFound } from '../../app/errors.js';
import { detail as eventDetail } from '../schedule/service.js';
import { complete } from './client.js';
import { gate, hostOf, parseExtracted, type AiCtx } from './service.js';

/** ADR 0313: read {discussed, decisions, open, tasks} from the model's answer */
export function parseMinutes(raw: string, members: { id: string; name: string }[]): Omit<AiMinutesDto, 'model' | 'host'> {
  const m = raw.match(/\{[\s\S]*\}/);
  let o: Record<string, unknown> = {};
  if (m) {
    try {
      const x = JSON.parse(m[0]) as unknown;
      if (x && typeof x === 'object' && !Array.isArray(x)) o = x as Record<string, unknown>;
    } catch {
      o = {};
    }
  }
  const list = (v: unknown, n: number) =>
    (Array.isArray(v) ? v : [])
      .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : ''))
      .map((x) => x.replace(/\*\*/g, '').replace(/^[-•*]\s*/, '').trim().slice(0, 2000))
      .filter(Boolean)
      .slice(0, n);
  return {
    discussed: list(o.discussed, 80),
    decisions: list(o.decisions, 40),
    open: list(o.open, 30),
    tasks: Array.isArray(o.tasks) && o.tasks.length ? parseExtracted(JSON.stringify(o.tasks), members).slice(0, 60) : [],
  };
}

/**
 * ADR 0313: minutes assistant (stage 1: notes or a pasted transcript). Sends the text, the event's title, date and
 * agenda titles and the names of project members (no guests). Nothing is created here – the person takes over what
 * fits: a protocol note linked to the event (normal page creation) and tasks (normal task import).
 */
export async function minutes(ctx: AiCtx & { access: Access }, input: { eventId: string; text: string }, lang: 'de' | 'en'): Promise<AiMinutesDto> {
  if (!seesTool(ctx.access, 'events')) throw notFound();
  if (stageOf(ctx.access) !== 'edit') throw forbidden('Ein Protokoll anlegen kann, wer bearbeiten darf.');
  const c = await gate(ctx, 'reading');
  const e = await eventDetail(ctx, input.eventId);
  const members = (
    await db.select({ id: schema.user.id, name: schema.user.name, role: schema.projectMember.role }).from(schema.projectMember).innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId)).where(eq(schema.projectMember.projectId, ctx.projectId)).limit(200)
  ).filter((m) => m.role !== 'guest');
  const de = lang === 'de';
  const names = members.map((m) => m.name).join('; ') || (de ? '(niemand)' : '(nobody)');
  const system = de
    ? `Du schreibst aus Notizen oder einem Transkript einer Besprechung ein knappes Ergebnisprotokoll. Antworte nur mit einem JSON-Objekt {"discussed": ["…"], "decisions": ["…"], "open": ["…"], "tasks": [{"title": "…", "note": "…", "due": "JJJJ-MM-TT" oder null, "person": "Name" oder null}]}. discussed: die besprochenen Punkte, je ein bis zwei Sätze mit dem Ergebnis, in der Reihenfolge des Ablaufs, wenn es einen gibt. decisions: nur ausdrücklich getroffene Entscheidungen. open: offene Fragen. tasks: vereinbarte Aufgaben, Titel beginnt mit einem Verb; due nur, wenn ein Termin genannt ist (Besprechung am ${e.startDay ?? 'unbekannt'}); person nur, wenn eindeutig jemand aus dieser Liste genannt ist, mit genau diesem Namen: ${names}. Nichts erfinden, keine wörtlichen Zitate, keine Aussagen über Personen, die nicht zur Sache gehören. Deutsch.`
    : `You write concise minutes from notes or a transcript of a meeting. Answer only with a JSON object {"discussed": ["…"], "decisions": ["…"], "open": ["…"], "tasks": [{"title": "…", "note": "…", "due": "YYYY-MM-DD" or null, "person": "name" or null}]}. discussed: the points discussed, one or two sentences each with the outcome, in agenda order if there is one. decisions: only decisions explicitly taken. open: open questions. tasks: agreed tasks, title starts with a verb; due only when a date is named (meeting on ${e.startDay ?? 'unknown'}); person only when someone from this list is clearly named, with exactly that name: ${names}. Invent nothing, no verbatim quotes, nothing about people beyond the matter. English.`;
  const head = `${de ? 'Termin' : 'Event'}: ${e.title}${e.startDay ? ` (${e.startDay})` : ''}${e.agenda.length ? `\n${de ? 'Ablauf' : 'Agenda'}: ${e.agenda.map((a) => a.title).join(' · ')}` : ''}`;
  const raw = await complete(system, `${head}\n\n${input.text}`, 4000, c);
  const r = parseMinutes(raw, members);
  if (!r.discussed.length && !r.decisions.length && !r.tasks.length && !r.open.length) throw badRequest('Aus dem Text ließ sich kein Protokoll erstellen. Bitte mehr Stichpunkte oder das Transkript einfügen.');
  await audit(db, { action: 'ai.minutes', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, event: e.id, chars: input.text.length, points: r.discussed.length, decisions: r.decisions.length, tasks: r.tasks.length } });
  return { ...r, model: c.model, host: hostOf(c) };
}
