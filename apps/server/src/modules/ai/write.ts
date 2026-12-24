import type { AiWriteDto } from '@werft/contracts';
import { badRequest } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db } from '../../platform/db/index.js';
import { complete } from './client.js';
import { gate, hostOf, type AiCtx } from './service.js';

type Action = 'shorten' | 'rephrase' | 'simplify' | 'fix' | 'translate';

const TASK: Record<Action, { de: string; en: string }> = {
  shorten: { de: 'Kürze den Text deutlich (etwa auf die Hälfte), ohne Inhalt zu verlieren.', en: 'Shorten the text clearly (to about half) without losing content.' },
  rephrase: { de: 'Formuliere den Text um: klarer und flüssiger, gleiche Aussage, ähnliche Länge.', en: 'Rephrase the text: clearer and smoother, same meaning, similar length.' },
  simplify: { de: 'Schreib den Text in einfacher, gut verständlicher Sprache: kurze Sätze, keine Fachwörter ohne Erklärung.', en: 'Rewrite the text in plain, easy language: short sentences, no jargon without explanation.' },
  fix: { de: 'Korrigiere nur Rechtschreibung, Grammatik und Zeichensetzung. Sonst nichts ändern.', en: 'Correct only spelling, grammar and punctuation. Change nothing else.' },
  translate: { de: 'Übersetze den Text.', en: 'Translate the text.' },
};

/** Strip what models like to add around the answer (quotes, "Here is …:", code fences) */
export function cleanWritten(raw: string): string {
  let s = raw.trim().replace(/^```[a-z]*\n?|\n?```$/g, '').trim();
  s = s.replace(/^(hier ist|hier die|here is|here's)[^\n]*:\s*\n+/i, '');
  if (/^["„“].*["“”]$/s.test(s) && !s.slice(1, -1).match(/["„“”]/)) s = s.slice(1, -1).trim();
  return s.slice(0, 20_000);
}

/** ADR 0312: writing help – sends only the selected passage; nothing is changed on the server */
export async function write(ctx: AiCtx, input: { text: string; action: Action; target?: 'de' | 'en' }, lang: 'de' | 'en'): Promise<AiWriteDto> {
  const c = await gate(ctx, 'writing');
  const target = input.target ?? (lang === 'de' ? 'en' : 'de');
  const goal = input.action === 'translate' ? (lang === 'de' ? `Übersetze den Text ins ${target === 'de' ? 'Deutsche' : 'Englische'}.` : `Translate the text into ${target === 'de' ? 'German' : 'English'}.`) : TASK[input.action][lang];
  const system =
    lang === 'de'
      ? `Du bist eine Schreibhilfe in einem Notizeditor. ${goal} Behalte Absätze, Aufzählungen und Namen bei. Antworte nur mit dem fertigen Text – keine Einleitung, keine Erklärung, keine Anführungszeichen.${input.action === 'translate' ? '' : ' Schreib in der Sprache des Textes.'}`
      : `You are a writing aid in a notes editor. ${goal} Keep paragraphs, lists and names. Answer only with the finished text – no introduction, no explanation, no quotes.${input.action === 'translate' ? '' : ' Write in the language of the text.'}`;
  const text = cleanWritten(await complete(system, input.text, Math.min(4000, Math.ceil(input.text.length / 2) + 400), c));
  if (!text) throw badRequest('Die KI hat keinen Text geliefert. Bitte versuch es noch einmal.');
  await audit(db, { action: 'ai.write', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { host: hostOf(c), model: c.model, op: input.action, chars: input.text.length } });
  return { text, model: c.model, host: hostOf(c) };
}
