/*
 * ADR 0329: „Mit KI einschätzen“ in the status card – the AI suggests on track / at risk / critical with a short note
 * for the team and its reasons, from what the lead sees (tasks, due dates, milestones, open decisions). Nothing is set
 * here; the lead takes it over in the editor. Noted in the AI journal with the status as saved.
 */
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { AiHealthDto } from '@werft/contracts';
import { forbidden, unprocessable } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { complete } from './client.js';
import { writeAiNote } from './journal.js';
import { registerNote, storeResult } from './results.js';
import { gate, hostOf, projectFacts, type AiCtx } from './service.js';

const KINDS = ['on_track', 'at_risk', 'critical'] as const;
const LABEL = { de: { on_track: 'Im Plan', at_risk: 'Gefährdet', critical: 'Kritisch' }, en: { on_track: 'On track', at_risk: 'At risk', critical: 'Critical' } };

export function parseHealth(raw: string): { kind: (typeof KINDS)[number]; note: string; reasons: string[] } | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as Record<string, unknown>;
    const kind = KINDS.find((k) => k === o.kind);
    const note = typeof o.note === 'string' ? o.note.replace(/\*\*/g, '').trim().slice(0, 2000) : '';
    if (!kind || !note) return null;
    const reasons = (Array.isArray(o.reasons) ? o.reasons : []).map((x) => String(x).replace(/^[-•*]\s*/, '').trim().slice(0, 300)).filter(Boolean).slice(0, 6);
    return { kind, note, reasons };
  } catch {
    return null;
  }
}

export async function assessHealth(ctx: AiCtx, lang: 'de' | 'en'): Promise<AiHealthDto> {
  if (ctx.role !== 'lead') throw forbidden('Den Projektstand setzt die Projektleitung.');
  const c = await gate(ctx, 'planning');
  const today = new Date().toISOString().slice(0, 10);
  const facts = await projectFacts(ctx, today);
  const [dec] = await db
    .select({ open: sql<number>`count(*)::int`, overdue: sql<number>`count(*) filter (where ${s.decisionRequest.dueDate} < ${today})::int` })
    .from(s.decisionRequest)
    .where(and(eq(s.decisionRequest.projectId, ctx.projectId), eq(s.decisionRequest.state, 'open')));
  const [stale] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.talkTopic)
    .where(and(eq(s.talkTopic.projectId, ctx.projectId), eq(s.talkTopic.decisionNeeded, true), isNull(s.talkTopic.resolvedAt), isNull(s.talkTopic.deletedAt), lt(s.talkTopic.lastActivityAt, new Date(Date.now() - 14 * 86_400_000))));
  const extra = `Offene Entscheidungsanfragen: ${dec?.open ?? 0} (davon überfällig: ${dec?.overdue ?? 0})\nThemen mit nötiger Entscheidung ohne Bewegung seit 14 Tagen: ${stale?.n ?? 0}`;
  const system =
    lang === 'de'
      ? 'Du schätzt den Stand eines Projekts für die Projektleitung ein. Antworte nur mit JSON {"kind": "on_track" | "at_risk" | "critical", "note": "…", "reasons": ["…"]}. on_track = im Plan, at_risk = gefährdet (einzelne Fristen oder Meilensteine wackeln), critical = kritisch (Meilensteine überfällig oder viel Wichtiges hängt). note: 2–4 Sätze für das Team, sachlich, ohne Schuldzuweisung, mit dem Wichtigsten und dem nächsten Schritt. reasons: 2–5 kurze Gründe aus den Daten. Nichts erfinden.'
      : 'You assess the state of a project for the project lead. Answer only with JSON {"kind": "on_track" | "at_risk" | "critical", "note": "…", "reasons": ["…"]}. note: 2–4 sentences for the team, factual, no blame, with the key point and the next step. reasons: 2–5 short reasons from the data. Invent nothing.';
  const raw = await complete(system, `${facts}\n${extra}`, 700, c);
  const r = parseHealth(raw);
  if (!r) throw unprocessable('Die KI hat keine verwertbare Einschätzung geliefert. Bitte noch einmal versuchen.');
  const resultId = await storeResult(ctx, 'status', { kind: r.kind, note: r.note });
  await audit(db, { action: 'ai.health', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, kind: r.kind } });
  return { ...r, resultId, model: c.model, host: hostOf(c) };
}

/** Journal: the status as it was saved after the assessment (waits briefly for the save to arrive) */
registerNote('status', async (ctx, row, lang) => {
  type Health = { kind: (typeof KINDS)[number]; note: string | null; at: string };
  let health: Health | null = null;
  for (let i = 0; i < 10 && !health; i++) {
    const [p] = await db.select({ settings: s.project.settings }).from(s.project).where(eq(s.project.id, ctx.projectId));
    const h = (p?.settings as { health?: Health } | null)?.health ?? null;
    if (h && Date.parse(h.at) >= row.createdAt.getTime()) health = h;
    else await new Promise((r) => setTimeout(r, 500));
  }
  if (!health) return false;
  const label = LABEL[lang][health.kind];
  return writeAiNote({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, actor: ctx.actor, key: `status:${row.id}`, title: lang === 'de' ? `Projektstand: ${label}` : `Project status: ${label}`, kind: 'update', paragraphs: [health.note ?? '', lang === 'de' ? `Eingeschätzt mit dem KI-Assistenten, bestätigt von ${ctx.actor.name}.` : `Assessed with the AI assistant, confirmed by ${ctx.actor.name}.`], refs: [], lang });
});
