/*
 * ADR 0329: „Dateien verstehen“ – summary, tasks, or an answer to a question about one file (PDF, Office, text).
 * Only the person who sees the file asks; the text of the current version is extracted on the server (pdftotext,
 * LibreOffice) and at most 60 000 characters are sent. Nothing is created here; tasks go through the normal import.
 */
import type { AiFileDto } from '@werft/contracts';
import { notFound, unprocessable } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { toText, type TextFailure } from '../../platform/office.js';
import { eq } from 'drizzle-orm';
import * as repo from '../files/repository.js';
import { forDownload } from '../files/service.js';
import { complete } from './client.js';
import { writeAiNote } from './journal.js';
import { registerNote, storeResult } from './results.js';
import { gate, hostOf, parseExtracted, type AiCtx } from './service.js';

const REASON: Record<TextFailure, string> = {
  unavailable: 'Auf diesem Server fehlt die Texterkennung für diesen Dateityp.',
  too_large: 'Die Datei ist zu groß.',
  encrypted: 'Die Datei ist verschlüsselt.',
  damaged: 'Die Datei ließ sich nicht lesen.',
  timeout: 'Das Auslesen hat zu lange gedauert.',
  too_many_pages: 'Die Datei hat zu viele Seiten.',
  unsupported: 'Diesen Dateityp kann die KI nicht lesen (PDF, Word, Excel, PowerPoint, OpenDocument und Text gehen).',
  empty: 'In der Datei steht kein lesbarer Text (vielleicht ein eingescanntes Bild).',
};

export async function understandFile(ctx: AiCtx, fileId: string, input: { mode: AiFileDto['mode']; question?: string }, lang: 'de' | 'en'): Promise<AiFileDto> {
  const file = await repo.fileDto(db, ctx.projectId, fileId, ctx.access, ctx.actor.id);
  if (!file || file.deletedAt) throw notFound();
  if (file.link) throw unprocessable('Ein Link hat keinen Inhalt, den die KI lesen kann.');
  const c = await gate(ctx, 'reading');
  const stored = await forDownload(ctx.projectId, fileId);
  if (!stored) throw notFound();
  const bytes = await storage.readAll(stored.storageKey).catch(() => {
    throw notFound('Die Datei fehlt im Speicher.');
  });
  const r = await toText(new Uint8Array(bytes), file.name);
  if (!r.ok) throw unprocessable(REASON[r.reason]);
  const de = lang === 'de';
  const head = `${de ? 'Datei' : 'File'}: ${file.name}${r.truncated ? (de ? ' (nur der Anfang)' : ' (beginning only)') : ''}\n\n${r.text}`;
  let text = '';
  let tasks: AiFileDto['tasks'] = [];
  if (input.mode === 'summary') {
    const system = de
      ? 'Fasse das Dokument für ein Projektteam zusammen: zuerst in zwei Sätzen, worum es geht; dann die wichtigsten Punkte als Spiegelstriche (höchstens 8); dann – falls vorhanden – Fristen, Beträge und Pflichten als eigene Spiegelstriche mit „Frist:“, „Betrag:“, „Pflicht:“. Nichts erfinden, kein Markdown außer Spiegelstrichen. Deutsch.'
      : 'Summarise the document for a project team: first two sentences on what it is about; then the key points as dashes (at most 8); then – if any – deadlines, amounts and obligations as separate dashes starting with "Deadline:", "Amount:", "Obligation:". Invent nothing, no markdown except dashes. English.';
    text = (await complete(system, head, 1200, c)).replace(/\*\*/g, '').trim();
  } else if (input.mode === 'ask') {
    const system = de
      ? 'Beantworte die Frage nur aus dem Dokument, kurz und genau. Nenne die Stelle (Abschnitt oder Seite), wenn erkennbar. Steht die Antwort nicht im Dokument, sag das. Deutsch, kein Markdown.'
      : 'Answer the question only from the document, briefly and precisely. Name the place (section or page) if recognisable. If the answer is not in the document, say so. English, no markdown.';
    text = (await complete(system, `${head}\n\n${de ? 'Frage' : 'Question'}: ${input.question}`, 800, c)).replace(/\*\*/g, '').trim();
  } else {
    const members = (await db.select({ id: s.user.id, name: s.user.name, role: s.projectMember.role }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(eq(s.projectMember.projectId, ctx.projectId)).limit(200)).filter((m) => m.role !== 'guest');
    const system = de
      ? `Lies aus dem Dokument die Aufgaben heraus, die das Projektteam erledigen muss (Fristen, Nachweise, Lieferungen, Pflichten). Antworte nur mit JSON [{"title": "…", "note": "…", "due": "JJJJ-MM-TT" oder null, "person": null}]. Titel beginnt mit einem Verb, note nennt die Stelle im Dokument. due nur bei einem genannten Datum. Höchstens 25. Nichts erfinden. Deutsch.`
      : `Extract the tasks the project team must do from the document (deadlines, reports, deliveries, obligations). Answer only with JSON [{"title": "…", "note": "…", "due": "YYYY-MM-DD" or null, "person": null}]. Title starts with a verb, note names the place in the document. due only for a named date. At most 25. Invent nothing. English.`;
    tasks = parseExtracted(await complete(system, head, 3000, c), members).slice(0, 25);
    if (!tasks.length) throw unprocessable('Im Dokument wurden keine Aufgaben gefunden.');
  }
  const resultId = await storeResult(ctx, 'file', { fileId, name: file.name, mode: input.mode, text: text.slice(0, 6000), tasks: tasks.map((t) => t.title) });
  await audit(db, { action: 'ai.file', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, file: fileId, mode: input.mode, chars: r.text.length, truncated: r.truncated } });
  return { mode: input.mode, text, tasks, truncated: r.truncated, resultId, model: c.model, host: hostOf(c) };
}

/** Journal: the summary, or which tasks were taken over from the file – only if everyone may see the file */
registerNote('file', async (ctx, row, lang, extra) => {
  const d = row.data as { fileId: string; name: string; mode: string; text: string; tasks: string[] };
  const de = lang === 'de';
  const taken = typeof extra.tasks === 'number' ? extra.tasks : 0;
  if (d.mode === 'tasks' && !taken) return false;
  const paragraphs =
    d.mode === 'tasks'
      ? [de ? `Aus der Datei „${d.name}“ wurden ${taken} Aufgaben übernommen.` : `${taken} tasks were taken over from the file "${d.name}".`]
      : [d.text, de ? `Zusammenfassung der Datei „${d.name}“.` : `Summary of the file "${d.name}".`];
  if (d.mode === 'ask') return false;
  return writeAiNote({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, actor: ctx.actor, key: `file:${row.id}`, title: d.mode === 'tasks' ? (de ? `Aufgaben aus „${d.name}“` : `Tasks from "${d.name}"`) : de ? `Zusammenfassung: ${d.name}` : `Summary: ${d.name}`, kind: 'insight', paragraphs, refs: [{ kind: 'file', id: d.fileId }], lang });
});

