import { useEffect, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TaskContactDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { useProjectSnapshot, usePeopleAllowed } from '../../platform/queries.js';

/**
 * ADR 0227: Beteiligte (Kontakte ohne Konto) an Aufgaben – für Zeilenhinweis, Tabellenfilter und Verteilung. Eine
 * Abfrage je Projekt; nur mit Werkzeug Personen und Personendaten-Recht (der Server prüft ohnehin, ohne Recht 403).
 * Zeilen lesen über einen einmal je Datenstand gebauten Index – keine Arbeit je Zeile und Abfrage.
 */
export const taskContactsKey = (projectId: string) => ['p', projectId, 'taskContacts'] as const;
const index = new WeakMap<TaskContactDto[], Map<string, TaskContactDto[]>>();
const byTask = (items: TaskContactDto[]) => {
  let m = index.get(items);
  if (!m) {
    m = new Map();
    for (const x of items) m.set(x.taskId, [...(m.get(x.taskId) ?? []), x]);
    index.set(items, m);
  }
  return m;
};
const NONE: TaskContactDto[] = [];

export function useTaskContacts(projectId: string) {
  const withPeople = !!useProjectSnapshot(projectId).data?.project.tools.includes('people');
  const allowed = usePeopleAllowed(projectId, withPeople);
  const q = useQuery({
    queryKey: taskContactsKey(projectId),
    queryFn: () => api.get<{ items: TaskContactDto[] }>(`/api/projects/${projectId}/task-contacts`),
    enabled: withPeople && allowed,
    staleTime: 30_000,
    retry: false,
  });
  const items = withPeople && allowed ? (q.data?.items ?? NONE) : NONE;
  // Zeilen lesen aus einem gemeinsamen Speicher – je Zeile nur ein Abo statt eigener Abfragen (große Listen)
  useEffect(() => publish(projectId, items), [projectId, items]);
  return { allowed: withPeople && allowed, items, of: (taskId: string) => byTask(items).get(taskId) ?? NONE };
}

let current: { projectId: string; items: TaskContactDto[] } = { projectId: '', items: NONE };
const listeners = new Set<() => void>();
function publish(projectId: string, items: TaskContactDto[]) {
  if (current.projectId === projectId && current.items === items) return;
  current = { projectId, items };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** Beteiligte einer Aufgabe – stabile Referenz, solange sich der Datenstand nicht ändert */
const useContactsOf = (projectId: string, taskId: string) =>
  useSyncExternalStore(subscribe, () => (current.projectId === projectId && current.items.length ? (byTask(current.items).get(taskId) ?? NONE) : NONE));

/** Kürzel aus dem Namen („Kim Berger“ → „KB“) */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toLocaleUpperCase(locale))
    .join('') || '?';

/** „Kim Berger – führt aus, liefert“ */
export const contactText = (c: TaskContactDto) => `${c.name} – ${c.roles.join(', ')}`;

/**
 * Zeilenhinweis: grauer Chip mit Umriss je beteiligtem Kontakt (bewusst anders als Zuständige – kein Konto); Rollen im
 * Tooltip und für Screenreader. Ab drei Kontakten zwei Chips und „+n“.
 */
export function ContactChips({ projectId, taskId }: { projectId: string; taskId: string }) {
  // Die Abfrage selbst hängt an der Ansicht (`useTaskContacts`); ohne Recht oder Daten bleibt der Speicher leer
  const list = useContactsOf(projectId, taskId);
  if (!list.length) return null;
  const shown = list.length > 2 ? list.slice(0, 2) : list;
  const all = list.map(contactText).join('; ');
  return (
    <span className="inline-flex min-h-9 items-center gap-0.5 px-0.5" title={t('contacts.involved', { list: all })} data-task-contacts={list.length}>
      <span className="sr-only">{t('contacts.involved', { list: all })}</span>
      {shown.map((c) => (
        <span key={c.contactId} aria-hidden className="grid h-6 min-w-6 place-items-center rounded-full border border-dashed border-zinc-400 px-1 text-[10px] font-medium text-zinc-600 dark:border-zinc-500 dark:text-zinc-300">
          {initials(c.name)}
        </span>
      ))}
      {list.length > shown.length && <span aria-hidden className="pl-0.5 text-[10px] text-zinc-500">+{list.length - shown.length}</span>}
    </span>
  );
}
