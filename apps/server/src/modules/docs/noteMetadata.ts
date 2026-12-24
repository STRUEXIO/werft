import type { MinutesContent } from '@werft/contracts';
import type { JSONContent } from '@tiptap/core';
import { t } from '../../platform/i18n/index.js';

/** Kleine Startvorlagen; eigener Seiteninhalt ab dem Anlegen, keine laufende Bindung an eine Vorlage. */
const bullets = (xs: string[]): JSONContent => ({ type: 'bulletList', content: xs.map((x) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: x }] }] })) });

export function templateContent(kind: 'meeting' | 'decision', event?: { id: string; agenda: { time: string | null; title: string }[] }, minutes?: MinutesContent): JSONContent {
  // ADR 0313: minutes taken over from the AI preview fill the meeting sections (empty sections stay as in the template)
  if (kind === 'meeting' && minutes) {
    const fill: [string, string[]][] = [[t('Vorbereitung'), []], [t('Besprochen'), minutes.discussed], [t('Entscheidungen'), minutes.decisions], [t('Aufgaben'), minutes.tasks], ...(minutes.open.length ? [[t('Offene Fragen'), minutes.open] as [string, string[]]] : [])];
    const content: JSONContent[] = fill.flatMap(([text, xs]) => [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] }, xs.length ? bullets(xs) : { type: 'paragraph' }]);
    if (event) content.unshift({ type: 'werftEmbed', attrs: { kind: 'event', ref: event.id, filter: 'open' } });
    return { type: 'doc', content };
  }
  // ADR 0244: headings in the language of the person creating the note
  const discussed = t('Besprochen');
  const sections = kind === 'meeting' ? [t('Vorbereitung'), discussed, t('Entscheidungen'), t('Aufgaben')] : [t('Fragestellung'), t('Optionen'), t('Entscheidung'), t('Begründung'), t('Nächste Schritte')];
  const content: JSONContent[] = sections.flatMap(text => [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] },
    // ADR 0226: Protokoll zu einem Termin – die Programmpunkte des Ablaufs als Unterpunkte von „Besprochen“
    ...(event && text === discussed && event.agenda.length
      ? event.agenda.flatMap(a => [{ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: a.time ? `${a.time} ${a.title}` : a.title }] }, { type: 'paragraph' }])
      : [{ type: 'paragraph' }]),
  ]);
  // Der Termin selbst steht als lebende Einbettung oben
  if (event) content.unshift({ type: 'werftEmbed', attrs: { kind: 'event', ref: event.id, filter: 'open' } });
  return { type: 'doc', content };
}

/** Metadaten nur im Export voranstellen; der bearbeitbare Seiteninhalt bleibt unverändert. */
export function withNoteMetadata(json: JSONContent, page: { noteDate?: string | null; tags?: string[] }): JSONContent {
  const parts: string[] = [];
  if (page.noteDate) parts.push(`Notizdatum: ${page.noteDate.split('-').reverse().join('.')}`);
  if (page.tags?.length) parts.push(`Tags: ${page.tags.join(', ')}`);
  return parts.length ? { ...json, content: [{ type: 'paragraph', content: [{ type: 'text', text: parts.join(' · '), marks: [{ type: 'italic' }] }] }, ...(json.content ?? [])] } : json;
}
