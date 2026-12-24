/**
 * Projektserien (G16, ADR 0093): Namensvorschlag für die nächste Ausgabe – eine Jahreszahl im Namen zählt hoch
 * („Sommerfest 2026“ → „Sommerfest 2027“), sonst wird die Ausgabe angehängt.
 */
export function nextEditionName(name: string, edition: number): string {
  const m = [...name.matchAll(/\b(19|20)\d{2}\b/g)].pop();
  if (m && m.index !== undefined) return name.slice(0, m.index) + String(Number(m[0]) + 1) + name.slice(m.index + 4);
  const base = name.replace(/\s*\(Ausgabe \d+\)$/, '');
  return `${base} (Ausgabe ${edition})`;
}
