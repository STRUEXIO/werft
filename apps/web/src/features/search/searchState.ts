export type SearchState = Record<string, string | undefined>;
/** Keep shareable filter URLs small; the server validates every value independently. */
export function searchState(raw: Record<string, unknown>): SearchState {
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => { const [k, v] = entry; return ['q', 'mode', 'project', 'workspace', 'area', 'tool', 'kind', 'person', 'relation', 'from', 'to', 'dateField', 'state', 'action'].includes(k) && typeof v === 'string' && v.length <= 200; }));
}
