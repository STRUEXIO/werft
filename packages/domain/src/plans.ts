/**
 * ADR 0357: geometry of plan elements, shared by the editor, the shared view and the PDF – so seats and numbers are
 * in the same place everywhere. Coordinates are plan units, relative to the element's centre, before rotation; y
 * grows downwards.
 */
export interface PlanShape {
  id: string;
  kind: string;
  w: number;
  h: number;
  seats: number;
}
export const SEAT_R = 9;
const SEAT_GAP = 3;

/** where the seats of a table or a chair row sit */
export function seatPositions(e: PlanShape): { x: number; y: number }[] {
  const n = Math.max(0, Math.min(60, Math.round(e.seats)));
  if (!n) return [];
  if (e.kind === 'round') {
    const r = e.w / 2 + SEAT_R + SEAT_GAP;
    return Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r };
    });
  }
  if (e.kind === 'rect') {
    // long sides first; a table that is taller than wide seats along its height
    const horizontal = e.w >= e.h;
    const len = horizontal ? e.w : e.h;
    const off = (horizontal ? e.h : e.w) / 2 + SEAT_R + SEAT_GAP;
    const a = Math.ceil(n / 2), b = n - a;
    const side = (k: number, sign: number) => Array.from({ length: k }, (_, i) => {
      const t = -len / 2 + ((i + 0.5) * len) / k;
      return horizontal ? { x: t, y: sign * off } : { x: sign * off, y: t };
    });
    return [...side(a, -1), ...side(b, 1)];
  }
  if (e.kind === 'row') {
    return Array.from({ length: n }, (_, i) => ({ x: -e.w / 2 + ((i + 0.5) * e.w) / n, y: 0 }));
  }
  return [];
}

/** seat size of a chair row (squares that fit the row) */
export function rowSeatSize(e: PlanShape): number {
  const n = Math.max(1, e.seats);
  return Math.max(4, Math.min(e.h, (e.w / n) * 0.8));
}

/** numbers of the markers, in drawing order (1, 2, 3 …) */
export function markerNumbers(elements: readonly PlanShape[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of elements) if (e.kind === 'marker') out.set(e.id, out.size + 1);
  return out;
}

/** totals for the legend: tables, seats, chair rows */
export function planTotals(elements: readonly PlanShape[]): { tables: number; seats: number; rows: number } {
  let tables = 0, seats = 0, rows = 0;
  for (const e of elements) {
    if (e.kind === 'round' || e.kind === 'rect') (tables++, (seats += e.seats));
    if (e.kind === 'row') (rows++, (seats += e.seats));
  }
  return { tables, seats, rows };
}

/* ---------- ADR 0357: starting layouts – the same in the web („Neuer Plan“) and in templates ---------- */
export const PLAN_PRESETS = ['empty', 'rounds', 'theater', 'banquet', 'stands'] as const;
export type PlanPreset = (typeof PLAN_PRESETS)[number];
export interface PresetElement {
  id: string;
  kind: 'round' | 'rect' | 'row' | 'area' | 'stage' | 'marker' | 'text' | 'wall';
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  label: string;
  seats: number;
  color: 'neutral' | 'blue' | 'green' | 'amber' | 'red' | 'violet';
  who: string;
  note: string;
}
export interface PresetWords {
  table: (n: number) => string;
  row: (letter: string) => string;
  stand: (n: number) => string;
  stage: string;
  headTable: string;
  entrance: string;
}
export const GERMAN_PRESET_WORDS: PresetWords = { table: (n) => `Tisch ${n}`, row: (l) => `Reihe ${l}`, stand: (n) => `Stand ${n}`, stage: 'Bühne', headTable: 'Ehrentisch', entrance: 'Eingang' };

/** a simple layout on 1200 × 800 plan units */
export function presetElements(p: PlanPreset, words: PresetWords, newId: () => string): PresetElement[] {
  const out: PresetElement[] = [];
  const put = (kind: PresetElement['kind'], x: number, y: number, o: Partial<PresetElement>) => out.push({ id: newId(), kind, x, y, w: 100, h: 100, rot: 0, label: '', seats: 0, color: 'neutral', who: '', note: '', ...o });
  let table = 0;
  if (p === 'rounds') {
    put('stage', 600, 90, { w: 360, h: 90, color: 'violet', label: words.stage });
    for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) put('round', 210 + c * 260, 330 + r * 260, { w: 120, h: 120, seats: 8, label: words.table(++table) });
  } else if (p === 'theater') {
    put('stage', 600, 90, { w: 600, h: 100, color: 'violet', label: words.stage });
    for (let r = 0; r < 8; r++) for (const x of [370, 830]) put('row', x, 230 + r * 60, { w: 380, h: 24, seats: 12, label: x < 600 ? words.row(String.fromCharCode(65 + r)) : '' });
  } else if (p === 'banquet') {
    put('stage', 600, 90, { w: 300, h: 80, color: 'violet', label: words.headTable });
    for (let r = 0; r < 3; r++) put('rect', 600, 280 + r * 190, { w: 760, h: 80, seats: 24, label: words.table(++table) });
  } else if (p === 'stands') {
    let n = 0;
    for (let r = 0; r < 2; r++) for (let c = 0; c < 5; c++) put('stage', 160 + c * 220, 200 + r * 330, { w: 180, h: 120, color: 'amber', label: words.stand(++n) });
    put('marker', 60, 740, { w: 32, h: 32, color: 'green', label: words.entrance });
  }
  return out;
}

/* ---------- ADR 0357 part 2: elements linked to a table of the event's guest list ---------- */
export interface LinkedTable {
  id: string;
  name: string;
  seats: number;
  taken: number;
  choices: Record<string, number>;
}
/** name and seats come from the guest list when an element is linked to one of its tables */
export function effectiveElement<E extends { kind: string; label: string; seats: number; tableId?: string }>(e: E, tables: readonly LinkedTable[] | undefined): E & { taken: number | null; table: LinkedTable | null } {
  const t = e.tableId && (e.kind === 'round' || e.kind === 'rect') ? tables?.find((x) => x.id === e.tableId) : undefined;
  if (!t) return { ...e, taken: null, table: null };
  return { ...e, label: t.name, seats: t.seats, taken: t.taken, table: t };
}
/** „Fleisch 4 · Vegetarisch 2“ */
export function choicesText(choices: Record<string, number>): string {
  return Object.entries(choices)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(' · ');
}
