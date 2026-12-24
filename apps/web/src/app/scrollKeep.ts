/**
 * ADR 0376: opening or closing a side panel (task, file, appointment, contact, …) only changes these search
 * parameters. The router scrolls to the top on every navigation by default – here the list stays where it was.
 */
export const PANEL_PARAMS: ReadonlySet<string> = new Set([
  'aufgabe', 'aufgabenbereich', 'datei', 'rueckmeldung', 'termin', 'terminbereich', 'kontakt', 'vorgang',
  'entscheidung', 'ziel', 'risiko', 'kosten', 'einsatz', 'eintrag', 'nachricht',
]);

type Loc = { pathname: string; search: Record<string, unknown> };

/** true = same page, only panel parameters changed → keep the scroll position */
export function keepsScroll(from: Loc, to: Loc): boolean {
  if (from.pathname !== to.pathname) return false;
  const keys = new Set([...Object.keys(from.search ?? {}), ...Object.keys(to.search ?? {})]);
  let changed = false;
  for (const k of keys) {
    if (JSON.stringify(from.search?.[k]) === JSON.stringify(to.search?.[k])) continue;
    if (!PANEL_PARAMS.has(k)) return false;
    changed = true;
  }
  return changed;
}
