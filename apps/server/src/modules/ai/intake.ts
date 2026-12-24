import { and, asc, eq, inArray } from 'drizzle-orm';
import { fullSearchQuery, type AiExtractDto, type AiReplyDto, type AiTriageDto } from '@werft/contracts';
import { contentRows } from '../search/repository.js';
import { searchContext } from '../search/policy.js';
import { forbidden, notFound } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema } from '../../platform/db/index.js';
import { ctxSees, stageOf } from '../access/service.js';
import { canTriage, itemDto, type IntakeCtx } from '../intake/service.js';
import { complete } from './client.js';
import { extractTasks, gate, hostOf } from './service.js';

const norm = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

/** Read the model's JSON object; anything unexpected becomes "no suggestion" */
export function parseTriage(raw: string): { summary: string; reason: string | null; area: string | null; person: string | null; state: 'clarify' | 'spam' | null; needsReply: boolean | null } {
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
  const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\*\*/g, '').slice(0, n) : null);
  const summary = str(o.summary, 600) ?? (m ? '' : raw.trim().slice(0, 600));
  return {
    summary,
    reason: str(o.reason, 400),
    area: str(o.area, 200),
    person: str(o.person, 200),
    state: o.state === 'clarify' || o.state === 'spam' ? o.state : null,
    needsReply: typeof o.needsReply === 'boolean' ? o.needsReply : null,
  };
}

/**
 * ADR 0310: suggestion for sorting one intake item – summary, area, assignee, state, reply needed.
 * Sends subject, the incoming messages (no internal notes, no sender address), area names and the names of people
 * who may handle intake. Only suggestions Werft can carry out are returned; nothing is changed here.
 */
export async function triageIntake(ctx: IntakeCtx, itemId: string, lang: 'de' | 'en'): Promise<AiTriageDto> {
  const item = await itemDto(db, ctx, itemId);
  if (!item) throw notFound();
  if (stageOf(ctx.access) !== 'edit') throw forbidden();
  const c = await gate(ctx, 'routine');
  const msgs = await db
    .select({ body: schema.intakeMessage.body })
    .from(schema.intakeMessage)
    .where(and(eq(schema.intakeMessage.itemId, itemId), eq(schema.intakeMessage.direction, 'in')))
    .orderBy(asc(schema.intakeMessage.createdAt))
    .limit(5);
  const text = msgs.map((x) => x.body).join('\n\n---\n\n').slice(0, 8000);
  const areas = (await db.select({ id: schema.area.id, name: schema.area.name }).from(schema.area).where(eq(schema.area.projectId, ctx.projectId)).orderBy(asc(schema.area.name)).limit(100)).filter((a) => ctxSees(ctx, a.id));
  const members = (await db.select({ id: schema.user.id, name: schema.user.name, role: schema.projectMember.role }).from(schema.projectMember).innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId)).where(eq(schema.projectMember.projectId, ctx.projectId)).limit(150)).filter((m) => m.role !== 'guest');
  // people who can handle intake somewhere in the areas this person sees (checked again for the chosen area below)
  const handlers: typeof members = [];
  for (const m of members) {
    if (await canTriage(db, ctx.projectId, m.id, item.areaId)) handlers.push(m);
    else if (areas.length && (await Promise.all(areas.slice(0, 20).map((a) => canTriage(db, ctx.projectId, m.id, a.id)))).some(Boolean)) handlers.push(m);
  }
  const de = lang === 'de';
  const system = de
    ? `Du hilfst, eine eingegangene Anfrage einzuordnen. Antworte nur mit einem JSON-Objekt {"summary": "…", "area": "Bereich" oder null, "person": "Name" oder null, "state": "clarify" | "spam" | null, "needsReply": true | false, "reason": "…"}. summary: ein bis zwei Sätze, worum es geht. area: nur ein Name aus dieser Liste, wenn die Anfrage eindeutig dorthin gehört: ${areas.map((a) => a.name).join('; ') || '(keine Bereiche)'}. person: nur ein Name aus dieser Liste, wenn klar ist, wer zuständig ist: ${handlers.map((m) => m.name).join('; ') || '(niemand)'}. state: "clarify", wenn Angaben fehlen, "spam" nur bei offensichtlicher Werbung oder Betrug, sonst null. needsReply: ob die anfragende Person eine Antwort erwartet. reason: ein kurzer Satz zur Begründung. Nichts erfinden. Deutsch.`
    : `You help sort an incoming request. Answer only with a JSON object {"summary": "…", "area": "area" or null, "person": "name" or null, "state": "clarify" | "spam" | null, "needsReply": true | false, "reason": "…"}. summary: one or two sentences on what it is about. area: only a name from this list, if the request clearly belongs there: ${areas.map((a) => a.name).join('; ') || '(no areas)'}. person: only a name from this list, if it is clear who should handle it: ${handlers.map((m) => m.name).join('; ') || '(nobody)'}. state: "clarify" if information is missing, "spam" only for obvious advertising or fraud, otherwise null. needsReply: whether the sender expects an answer. reason: one short sentence. Invent nothing. English.`;
  const raw = await complete(system, `${de ? 'Betreff' : 'Subject'}: ${item.subject}\n\n${text || (de ? '(kein Text)' : '(no text)')}`, 800, c);
  const p = parseTriage(raw);
  const byArea = new Map(areas.map((a) => [norm(a.name), a]));
  const area = p.area ? byArea.get(norm(p.area)) ?? null : null;
  const target = area?.id ?? item.areaId;
  const who = p.person ? handlers.find((m) => norm(m.name) === norm(p.person)) : undefined;
  const assignee = who && who.id !== item.assigneeId && (await canTriage(db, ctx.projectId, who.id, target)) ? { id: who.id, name: who.name } : null;
  const result: AiTriageDto = {
    summary: p.summary,
    reason: p.reason,
    area: area && area.id !== item.areaId ? { id: area.id, name: area.name } : null,
    assignee,
    state: p.state && p.state !== item.state && item.state !== 'closed' ? p.state : null,
    needsReply: p.needsReply !== null && p.needsReply !== item.needsReply ? p.needsReply : null,
    model: c.model,
    host: hostOf(c),
  };
  await audit(db, { action: 'ai.triage', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: result.host, model: c.model, item: itemId, chars: text.length } });
  return result;
}

/**
 * ADR 0315: tasks from an intake item – the server puts the text together like the triage (subject and up to five
 * incoming messages, max. 8000 characters; never internal notes or the sender address). Nothing is created here.
 */
export async function extractFromIntake(ctx: IntakeCtx, itemId: string, lang: 'de' | 'en'): Promise<AiExtractDto> {
  const item = await itemDto(db, ctx, itemId);
  if (!item) throw notFound();
  if (stageOf(ctx.access) !== 'edit') throw forbidden();
  const msgs = await db
    .select({ body: schema.intakeMessage.body })
    .from(schema.intakeMessage)
    .where(and(eq(schema.intakeMessage.itemId, itemId), eq(schema.intakeMessage.direction, 'in')))
    .orderBy(asc(schema.intakeMessage.createdAt))
    .limit(5);
  const text = msgs.map((x) => x.body).join('\n\n---\n\n').slice(0, 8000);
  return extractTasks(ctx, `${lang === 'de' ? 'Betreff' : 'Subject'}: ${item.subject}\n\n${text || (lang === 'de' ? '(kein Text)' : '(no text)')}`, lang, 'intake');
}

/**
 * ADR 0329: draft of a reply to the sender. Sends subject, the conversation (incoming and sent messages, no internal
 * notes, no addresses), the sender's name for the greeting and up to three notes from the project that match the
 * subject (found with the person's own rights). Nothing is sent – the person edits the draft and sends it.
 */
export async function draftReply(ctx: IntakeCtx, itemId: string, input: { hint?: string; tone?: 'formal' | 'friendly' }, lang: 'de' | 'en'): Promise<AiReplyDto> {
  const item = await itemDto(db, ctx, itemId);
  if (!item) throw notFound();
  if (stageOf(ctx.access) !== 'edit') throw forbidden();
  const c = await gate(ctx, 'writing');
  const de = lang === 'de';
  const msgs = await db
    .select({ body: schema.intakeMessage.body, direction: schema.intakeMessage.direction, createdAt: schema.intakeMessage.createdAt })
    .from(schema.intakeMessage)
    .where(and(eq(schema.intakeMessage.itemId, itemId), inArray(schema.intakeMessage.direction, ['in', 'out'])))
    .orderBy(asc(schema.intakeMessage.createdAt))
    .limit(10);
  const talk = msgs.map((m) => `${m.direction === 'in' ? (de ? 'Anfrage' : 'Request') : de ? 'Unsere Antwort' : 'Our reply'} (${m.createdAt.toISOString().slice(0, 10)}):\n${m.body.slice(0, 3000)}`).join('\n\n---\n\n').slice(0, 10000);
  // notes of the project that fit the subject – with the person's own rights
  // the longer words of the subject, each searched on its own; notes found by several words first
  const words = [...new Set(item.subject.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3))].sort((a, b) => b.length - a.length).slice(0, 4);
  const used: AiReplyDto['used'] = [];
  let background = '';
  if (words.length) {
    const sctx = await searchContext(ctx.actor, fullSearchQuery.parse({ project: ctx.projectId }));
    const score = new Map<string, { hit: { id: string; title: string }; n: number }>();
    for (const w of words) for (const h of await contentRows(sctx, fullSearchQuery.parse({ mode: 'contents', q: w, kind: 'page', limit: 5 }))) score.set(h.id, { hit: h, n: (score.get(h.id)?.n ?? 0) + 1 });
    const hits = [...score.values()].sort((a, b) => b.n - a.n).slice(0, 3).map((x) => x.hit);
    if (hits.length) {
      const texts = await db.select({ id: schema.docContent.pageId, text: schema.docContent.text }).from(schema.docContent).where(inArray(schema.docContent.pageId, hits.map((h) => h.id)));
      for (const h of hits) {
        const t = texts.find((x) => x.id === h.id)?.text?.trim();
        if (!t) continue;
        used.push({ kind: 'page', id: h.id, title: h.title });
        background += `\n\n${de ? 'Notiz' : 'Note'} „${h.title}“:\n${t.slice(0, 2500)}`;
      }
    }
  }
  const [p] = await db.select({ name: schema.project.name }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
  const formal = input.tone !== 'friendly';
  const system = de
    ? `Du entwirfst eine Antwort auf eine eingegangene Anfrage im Namen von ${ctx.actor.name} (Projekt „${p?.name ?? ''}“). ${formal ? 'Ton: höflich und sachlich, Anrede mit „Sie“.' : 'Ton: freundlich und persönlich, Anrede mit „du“, wenn die Anfrage duzt, sonst „Sie“.'} Beantworte, was gefragt ist, mit den Angaben aus dem Verlauf und den Notizen. Was du nicht weißt, sagst du nicht zu und erfindest es nicht – schreib stattdessen, dass es nachgereicht wird, oder setze [bitte ergänzen]. Anrede mit dem Namen der Person, wenn bekannt, kurzer Gruß mit dem Namen von ${ctx.actor.name}. Nur der Text der Antwort, keine Betreffzeile, kein Markdown. Deutsch.`
    : `You draft a reply to an incoming request on behalf of ${ctx.actor.name} (project "${p?.name ?? ''}"). Tone: ${formal ? 'polite and factual' : 'friendly and personal'}. Answer what is asked with the information in the conversation and the notes. Do not promise or invent what you do not know – say it will follow, or write [please add]. Greet the person by name if known, close with ${ctx.actor.name}'s name. Only the text of the reply, no subject, no markdown. English.`;
  const userText = [`${de ? 'Betreff' : 'Subject'}: ${item.subject}`, item.senderName ? `${de ? 'Name der anfragenden Person' : 'Name of the sender'}: ${item.senderName}` : '', input.hint ? `${de ? 'Hinweis für die Antwort' : 'Note for the reply'}: ${input.hint}` : '', `\n${talk || (de ? '(kein Text)' : '(no text)')}`, background ? `\n${de ? 'Hintergrund aus dem Projekt' : 'Background from the project'}:${background}` : ''].filter(Boolean).join('\n');
  const text = (await complete(system, userText, 1200, c)).replace(/\*\*/g, '').trim();
  await audit(db, { action: 'ai.reply', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, item: itemId, notes: used.length } });
  return { text, used, model: c.model, host: hostOf(c) };
}
