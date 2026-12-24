/*
 * ADR 0329: evaluation of form submissions. Werft counts choices, yes/no and numbers itself; only free-text answers
 * (never name, e-mail, phone, files or consent) go to the AI, which summarises them with how often a point came up.
 * Only the project lead (who manages forms), only submissions the lead may see, never shortened ones.
 * Noted in the AI journal with the facts – only if every reader of the journal sees intake and the form's area.
 */
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { AiFormEvalDto, AiFormEvalField, FormAnswer, FormField } from '@werft/contracts';
import { notFound, unprocessable } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { intakeCondition, seesTool } from '../access/service.js';
import type { IntakeCtx } from '../intake/service.js';
import { complete } from './client.js';
import { allReaders, writeAiNote } from './journal.js';
import { registerNote, storeResult } from './results.js';
import { gate, hostOf } from './service.js';

const FREE = ['text', 'long'];
const COUNTED = ['choice', 'multi', 'check', 'consent'];

export function countFields(fields: FormField[], answers: Record<string, FormAnswer>[]): AiFormEvalField[] {
  const out: AiFormEvalField[] = [];
  for (const f of fields) {
    if (f.kind === 'section' || f.kind === 'file' || f.kind === 'email' || f.kind === 'phone' || f.role === 'name' || f.role === 'email') continue;
    const vals = answers.map((a) => a[f.key]).filter((v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length));
    const base: AiFormEvalField = { key: f.key, label: f.label, kind: f.kind, answered: vals.length };
    if (COUNTED.includes(f.kind)) {
      const m = new Map<string, number>();
      for (const v of vals) for (const x of Array.isArray(v) ? v : [typeof v === 'boolean' ? (v ? 'ja' : 'nein') : String(v)]) m.set(String(x), (m.get(String(x)) ?? 0) + 1);
      out.push({ ...base, counts: [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n) });
    } else if (f.kind === 'number') {
      const ns = vals.map(Number).filter(Number.isFinite);
      out.push({ ...base, avg: ns.length ? Math.round((ns.reduce((a, b) => a + b, 0) / ns.length) * 10) / 10 : null, min: ns.length ? Math.min(...ns) : null, max: ns.length ? Math.max(...ns) : null });
    } else out.push(base);
  }
  return out;
}

export function parseEval(raw: string): { summary: string; points: { text: string; n: number }[]; wishes: string[] } {
  const m = raw.match(/\{[\s\S]*\}/);
  let o: Record<string, unknown> = {};
  try {
    if (m) o = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    o = {};
  }
  const summary = typeof o.summary === 'string' ? o.summary.replace(/\*\*/g, '').trim().slice(0, 2000) : raw.trim().slice(0, 2000);
  const points = (Array.isArray(o.points) ? o.points : [])
    .map((p) => (p && typeof p === 'object' ? { text: String((p as { text?: unknown }).text ?? '').trim().slice(0, 300), n: Math.max(1, Math.round(Number((p as { n?: unknown }).n)) || 1) } : null))
    .filter((p): p is { text: string; n: number } => !!p && !!p.text)
    .slice(0, 12);
  const wishes = (Array.isArray(o.wishes) ? o.wishes : []).map((w) => String(w).trim().slice(0, 300)).filter(Boolean).slice(0, 8);
  return { summary, points, wishes };
}

export async function evaluateForm(ctx: IntakeCtx, formId: string, input: { focus?: string }, lang: 'de' | 'en'): Promise<AiFormEvalDto> {
  const [f] = await db.select().from(s.intakeForm).where(and(eq(s.intakeForm.id, formId), eq(s.intakeForm.projectId, ctx.projectId)));
  if (!f) throw notFound('Dieses Formular gibt es nicht mehr.');
  const c = await gate(ctx, 'reading');
  const items = await db
    .select({ payload: s.intakeReceipt.payload })
    .from(s.intakeItem)
    .innerJoin(s.intakeReceipt, and(eq(s.intakeReceipt.itemId, s.intakeItem.id)))
    .where(and(eq(s.intakeItem.formId, f.id), isNull(s.intakeItem.redactedAt), intakeCondition(ctx.access, s.intakeItem.areaId, s.intakeItem.assigneeId)))
    .orderBy(asc(s.intakeItem.receivedAt))
    .limit(2000);
  const answers = items.map((i) => ((i.payload as { answers?: Record<string, FormAnswer> } | null)?.answers ?? {}) as Record<string, FormAnswer>).filter((a) => Object.keys(a).length);
  if (!answers.length) throw unprocessable('Zu diesem Formular gibt es noch keine Einreichungen.');
  const fields = (f.fields as FormField[]).filter((x) => x.kind !== 'section');
  const counted = countFields(fields, answers);
  const de = lang === 'de';
  const facts = counted
    .map((x) =>
      x.counts ? `${x.label}: ${x.counts.map((c2) => `${c2.value} ${c2.n}`).join(' · ')}` : x.avg !== undefined ? `${x.label}: Durchschnitt ${x.avg ?? '–'} (min ${x.min ?? '–'}, max ${x.max ?? '–'}, ${x.answered} Antworten)` : '',
    )
    .filter(Boolean)
    .join('\n');
  let free = '';
  for (const fd of fields.filter((x) => FREE.includes(x.kind) && x.role !== 'name' && x.role !== 'email')) {
    const texts = answers.map((a) => a[fd.key]).filter((v): v is string => typeof v === 'string' && v.trim().length > 2).slice(0, 300);
    if (texts.length) free += `\n\n${de ? 'Freitext' : 'Free text'} „${fd.label}“ (${texts.length}):\n${texts.map((t) => `- ${t.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')}`;
    if (free.length > 40_000) break;
  }
  const system = de
    ? `Du wertest Einreichungen eines Formulars aus. Die Zahlen hat Werft schon gezählt – übernimm sie, rechne nicht neu. Antworte nur mit JSON {"summary": "…", "points": [{"text": "…", "n": Anzahl}], "wishes": ["…"]}. summary: 3–5 Sätze mit den wichtigsten Ergebnissen. points: die häufigsten Aussagen aus den Freitexten, n = wie viele Antworten das ungefähr sagen, häufigste zuerst, höchstens 10. wishes: konkrete Wünsche oder Verbesserungsvorschläge, höchstens 6. Keine Namen, keine Zitate, die Personen erkennbar machen, nichts erfinden.${input.focus ? ` Achte besonders auf: ${input.focus}` : ''} Deutsch.`
    : `You evaluate form submissions. Werft already counted the numbers – use them, do not recount. Answer only with JSON {"summary": "…", "points": [{"text": "…", "n": count}], "wishes": ["…"]}. summary: 3–5 sentences with the key results. points: the most frequent statements from the free texts, n = roughly how many answers say it, most frequent first, at most 10. wishes: concrete wishes or suggestions, at most 6. No names, no quotes that identify people, invent nothing.${input.focus ? ` Pay attention to: ${input.focus}` : ''} English.`;
  const raw = await complete(system, `${de ? 'Formular' : 'Form'}: ${f.title}\n${de ? 'Einreichungen' : 'Submissions'}: ${answers.length}\n\n${facts}${free}`, 2000, c);
  const r = parseEval(raw);
  const resultId = await storeResult(ctx, 'forms', { formId: f.id, title: f.title, areaId: f.areaId, total: answers.length, fields: counted, ...r });
  await audit(db, { action: 'ai.forms', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, form: f.id, submissions: answers.length, chars: free.length } });
  return { title: f.title, total: answers.length, fields: counted, ...r, resultId, model: c.model, host: hostOf(c) };
}

/** Plain lines of an evaluation (journal entry and note text) */
export function evalLines(d: { title: string; total: number; fields: AiFormEvalField[]; summary: string; points: { text: string; n: number }[]; wishes: string[] }, lang: 'de' | 'en'): string[] {
  const de = lang === 'de';
  const counts = d.fields
    .filter((x) => x.counts?.length || (x.avg !== undefined && x.avg !== null))
    .map((x) => (x.counts ? `${x.label}: ${x.counts.slice(0, 6).map((c) => `${c.value} (${c.n})`).join(', ')}` : `${x.label}: ${de ? 'Durchschnitt' : 'average'} ${String(x.avg).replace('.', de ? ',' : '.')}`));
  return [
    d.summary,
    counts.length ? `${de ? 'Zahlen' : 'Figures'} (${d.total} ${de ? 'Einreichungen' : 'submissions'}): ${counts.join(' · ')}` : `${d.total} ${de ? 'Einreichungen' : 'submissions'}.`,
    d.points.length ? `${de ? 'Häufigste Aussagen' : 'Most frequent points'}: ${d.points.map((p) => `${p.text} (${p.n})`).join(' · ')}` : '',
    d.wishes.length ? `${de ? 'Wünsche' : 'Wishes'}: ${d.wishes.join(' · ')}` : '',
  ].filter(Boolean);
}

registerNote('forms', async (ctx, row, lang) => {
  const d = row.data as Parameters<typeof evalLines>[0] & { areaId: string | null; formId: string };
  // the facts come from intake: everyone who reads the journal must see intake (and the form's area)
  if (!(await allReaders(ctx.projectId, (a) => seesTool(a, 'intake') && a.sees(d.areaId ?? null)))) return false;
  return writeAiNote({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, actor: ctx.actor, key: `forms:${row.id}`, title: lang === 'de' ? `Auswertung „${d.title}“: ${d.total} Einreichungen` : `Evaluation "${d.title}": ${d.total} submissions`, kind: 'insight', paragraphs: evalLines(d, lang), refs: [], lang });
});
