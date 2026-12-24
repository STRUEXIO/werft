import type { AiNoteSummaryDto } from '@werft/contracts';
import { badRequest } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db } from '../../platform/db/index.js';
import { complete } from './client.js';
import { gate, hostOf, type AiCtx } from './service.js';
import { cleanWritten } from './write.js';

/**
 * ADR 0369: summary of a whole note. Sends only the note's text (as the editor shows it); nothing is changed on the
 * server – the person inserts or copies the preview.
 */
export async function summarizeNote(ctx: AiCtx, input: { text: string }, lang: 'de' | 'en'): Promise<AiNoteSummaryDto> {
  const c = await gate(ctx, 'reading');
  const system =
    lang === 'de'
      ? 'Du fasst eine Notiz aus einem Projekt zusammen. Schreib zuerst zwei bis drei Sätze, worum es geht. Danach – nur wenn es im Text vorkommt – kurze Stichpunkte unter „Ergebnisse“, „Offene Fragen“ und „Nächste Schritte“ (jeweils höchstens fünf, beginnend mit „- “). Nur was im Text steht, nichts dazu erfinden; Namen, Termine und Zahlen genau übernehmen. Höchstens 200 Wörter. Keine Einleitung wie „Hier ist“, kein Markdown außer den Stichpunkten. Schreib in der Sprache der Notiz.'
      : 'You summarise a note from a project. First write two to three sentences on what it is about. Then – only if the text has them – short bullet points under “Results”, “Open questions” and “Next steps” (at most five each, starting with “- ”). Only what is in the text, invent nothing; keep names, dates and figures exact. At most 200 words. No introduction like “Here is”, no markdown except the bullets. Write in the language of the note.';
  const text = cleanWritten(await complete(system, input.text, 1200, c));
  if (!text) throw badRequest('Die KI hat keine Zusammenfassung geliefert. Bitte versuch es noch einmal.');
  await audit(db, { action: 'ai.note_summary', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, chars: input.text.length } });
  return { text: text.slice(0, 6000), model: c.model, host: hostOf(c) };
}
