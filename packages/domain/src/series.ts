/**
 * Project series (G16, ADR 0093): Name proposal for the next edition – a year in the name counts up
 * (“Summerfest 2026” → “Summerfest 2027”), otherwise the edition will be attached.
 */
export function nextEditionName(name: string, edition: number): string {
  const m = [...name.matchAll(/\b(19|20)\d{2}\b/g)].pop();
  if (m && m.index !== undefined) return name.slice(0, m.index) + String(Number(m[0]) + 1) + name.slice(m.index + 4);
  const base = name.replace(/\s*\(Ausgabe \d+\)$/, '');
  return `${base} (Ausgabe ${edition})`;
}
