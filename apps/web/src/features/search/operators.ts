import type { SearchState } from './searchState.js';

/**
 * 0.312: search operators in the search field (German and English) – they set the existing filters of the full
 * search, the rest stays the search text. Unknown operators stay text; nothing is sent that the filters could not.
 *
 *   typ:aufgabe · zuständig:ich · zuständig:anna · von:ich · status:offen · fällig:diese-woche · geändert:heute
 *   type:task · assignee:me · from:me · status:done · due:overdue · updated:this-week
 */
const KIND: Record<string, string> = {
  aufgabe: 'task', aufgaben: 'task', task: 'task', tasks: 'task',
  notiz: 'page', notizen: 'page', seite: 'page', page: 'page', pages: 'page', note: 'page', notes: 'page',
  datei: 'file', dateien: 'file', file: 'file', files: 'file',
  ordner: 'folder', folder: 'folder',
  thema: 'topic', themen: 'topic', topic: 'topic', topics: 'topic',
  journal: 'journal',
  termin: 'event', termine: 'event', event: 'event', events: 'event',
  kontakt: 'contact', kontakte: 'contact', contact: 'contact', contacts: 'contact',
  vorgang: 'intake', vorgänge: 'intake', eingang: 'intake', intake: 'intake',
  entscheidung: 'decision', entscheidungen: 'decision', decision: 'decision', decisions: 'decision',
  ziel: 'goal', ziele: 'goal', goal: 'goal', goals: 'goal',
  risiko: 'risk', risiken: 'risk', risk: 'risk', risks: 'risk',
  einsatz: 'shift', einsätze: 'shift', shift: 'shift', shifts: 'shift',
  abstimmung: 'poll', abstimmungen: 'poll', umfrage: 'poll', terminfindung: 'poll', poll: 'poll', polls: 'poll',
  kommentar: 'comment', kommentare: 'comment', comment: 'comment', comments: 'comment',
};
const STATE: Record<string, string> = { offen: 'open', open: 'open', erledigt: 'done', fertig: 'done', done: 'done', alle: 'all', all: 'all' };
const ME = new Set(['ich', 'me', 'mir', 'mich']);
const ASSIGNEE = new Set(['zuständig', 'zustaendig', 'assignee', 'verantwortlich', 'für', 'fuer', 'for']);
const CREATOR = new Set(['von', 'from', 'by', 'erstellt', 'creator']);
const DUE = new Set(['fällig', 'faellig', 'due', 'frist']);
const UPDATED = new Set(['geändert', 'geaendert', 'updated', 'changed', 'bearbeitet']);
const CREATED = new Set(['angelegt', 'created', 'neu']);

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** A named period relative to today → [from, to] (weeks Monday–Sunday) */
export function period(word: string, today: Date): [string | undefined, string | undefined] | null {
  const dow = (today.getDay() + 6) % 7; // 0 = Monday
  const monday = plus(today, -dow);
  switch (word) {
    case 'heute': case 'today': return [iso(today), iso(today)];
    case 'morgen': case 'tomorrow': return [iso(plus(today, 1)), iso(plus(today, 1))];
    case 'gestern': case 'yesterday': return [iso(plus(today, -1)), iso(plus(today, -1))];
    case 'diese-woche': case 'woche': case 'this-week': case 'week': return [iso(monday), iso(plus(monday, 6))];
    case 'nächste-woche': case 'naechste-woche': case 'next-week': return [iso(plus(monday, 7)), iso(plus(monday, 13))];
    case 'letzte-woche': case 'last-week': return [iso(plus(monday, -7)), iso(plus(monday, -1))];
    case 'dieser-monat': case 'monat': case 'this-month': case 'month':
      return [iso(new Date(today.getFullYear(), today.getMonth(), 1)), iso(new Date(today.getFullYear(), today.getMonth() + 1, 0))];
    case 'überfällig': case 'ueberfaellig': case 'overdue': return [undefined, iso(plus(today, -1))];
    default: return /^\d{4}-\d{2}-\d{2}$/.test(word) ? [word, word] : null;
  }
}

/** Split into tokens; "quoted phrases" stay together */
function tokens(text: string): string[] {
  return text.match(/"[^"]*"|\S+/g) ?? [];
}

export function applyOperators(text: string, today: Date, people: { id: string; name: string }[] = []): { q: string; patch: SearchState; used: number } {
  const patch: SearchState = {};
  const rest: string[] = [];
  let used = 0;
  for (const tok of tokens(text)) {
    const m = /^([^\s:"]+):(.+)$/.exec(tok);
    if (!m) {
      rest.push(tok);
      continue;
    }
    const op = m[1]!.toLowerCase();
    const value = m[2]!.replace(/^"|"$/g, '').toLowerCase();
    let ok = true;
    if (op === 'typ' || op === 'type' || op === 'art' || op === 'kind') {
      if (KIND[value]) patch.kind = KIND[value];
      else ok = false;
    } else if (op === 'status' || op === 'is' || op === 'ist') {
      if (STATE[value]) patch.state = STATE[value];
      else ok = false;
    } else if (ASSIGNEE.has(op) || CREATOR.has(op)) {
      const person = ME.has(value) ? 'me' : people.find((p) => p.name.toLowerCase() === value || p.name.toLowerCase().split(/\s+/)[0] === value || p.name.toLowerCase().startsWith(value))?.id;
      if (person) {
        patch.person = person;
        patch.relation = CREATOR.has(op) ? 'created' : 'responsible';
      } else ok = false;
    } else if (DUE.has(op) || UPDATED.has(op) || CREATED.has(op)) {
      const range = period(value, today);
      if (range) {
        patch.dateField = DUE.has(op) ? 'due' : UPDATED.has(op) ? 'updated' : 'created';
        patch.from = range[0];
        patch.to = range[1];
        if (DUE.has(op) && (value === 'überfällig' || value === 'ueberfaellig' || value === 'overdue')) patch.state = 'open';
      } else ok = false;
    } else ok = false;
    if (ok) used += 1;
    else rest.push(tok);
  }
  return { q: rest.join(' '), patch, used };
}

const KNOWN_OPS = new Set(['typ', 'type', 'art', 'kind', 'status', 'is', 'ist', ...ASSIGNEE, ...CREATOR, ...DUE, ...UPDATED, ...CREATED]);
/** 0.313: does the text contain at least one known operator? (command palette offers the filtered full search) */
export function hasOperators(text: string): boolean {
  return tokens(text).some((tok) => {
    const m = /^([^\s:"]+):(.+)$/.exec(tok);
    return !!m && KNOWN_OPS.has(m[1]!.toLowerCase());
  });
}
