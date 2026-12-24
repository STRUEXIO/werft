import type { EventWhen } from '@werft/contracts';
import { locale } from '../../i18n/index.js';

/* ADR 0307/0308: Texte für Vorschläge – geteilt von Projektansicht und öffentlicher Seite */
export const dayText = (d: string, weekday = true) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { ...(weekday ? { weekday: 'short' } : {}), day: '2-digit', month: '2-digit', year: 'numeric' });

/** Termin eines Vorschlags als Text: „Fr., 12.03.2027 · 14:00–16:00“ bzw. „ganztägig“ */
export function whenText(w: EventWhen | null) {
  if (!w) return '';
  const start = dayText(w.startDay);
  const end = w.endDay && w.endDay !== w.startDay ? ` – ${dayText(w.endDay)}` : '';
  return w.allDay ? `${start}${end}` : `${start}${end} · ${w.startTime}–${w.endTime}`;
}
export const optionText = (o: { label: string | null; when: EventWhen | null }) => (o.when ? [whenText(o.when), o.label].filter(Boolean).join(' · ') : (o.label ?? ''));


/** Vorschlag mit den meisten Ja (dann Vielleicht) – Vorbelegung beim Schließen; verborgene Zähler → erster Vorschlag */
export function leading(p: { options: { id: string; yes: number | null; maybe: number | null }[] }): string | null {
  const scored = p.options.filter((o) => o.yes !== null).map((o) => ({ id: o.id, s: (o.yes ?? 0) * 2 + (o.maybe ?? 0) }));
  if (!scored.length) return p.options[0]?.id ?? null;
  return scored.reduce((a, b) => (b.s > a.s ? b : a)).id;
}
