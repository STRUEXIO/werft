import type { Companion } from '@werft/contracts';

/**
 * ADR 0343: guest details from an RSVP form, by the field labels people actually use – „Mit wie vielen Personen
 * insgesamt?“, „Begleitung“, „Menü“, „Essenswünsche“, „Unverträglichkeiten“. Only fills what is clearly there;
 * everything else stays for the planner. Never more than 20 companions.
 */
interface Field {
  key: string;
  label: string;
  kind: string;
}
const text = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : typeof v === 'number' ? String(v) : '').trim();

export function guestFromForm(fields: Field[], answers: Record<string, unknown>): { menu?: string; diet?: string; companions?: Companion[] } {
  const out: { menu?: string; diet?: string; companions?: Companion[] } = {};
  const diets: string[] = [];
  for (const f of fields) {
    const v = text(answers[f.key]);
    if (!v) continue;
    const l = f.label.toLowerCase();
    if (/(menü|menu|hauptgang|gericht)/.test(l) && f.kind === 'choice') out.menu = v.slice(0, 60);
    else if (/(essen|allerg|unverträg|diät|ernähr|speise|menü|menu)/.test(l)) diets.push(v);
    else if (/(person|begleit|anzahl|wie viele|gäste)/.test(l)) {
      const n = Number(/\d+/.exec(v)?.[0] ?? NaN);
      if (!Number.isFinite(n)) continue;
      // ‘insGesamt’/‘Personen’ counts the guest themself; ‘Accompaniment’ counts only the others
      const others = /begleit/.test(l) && !/insgesamt/.test(l) ? n : n - 1;
      const count = Math.max(0, Math.min(20, others));
      if (count) out.companions = Array.from({ length: count }, (_, i) => ({ id: `f${i + 1}`, name: '', menu: '', child: false, diet: '', extra: {} }));
    }
  }
  if (diets.length) out.diet = diets.join('; ').slice(0, 300);
  return out;
}
