import '../../i18n/deLazy.js';
import type { AreaDto, ContactNameDto, CustomFieldDto, EventListDto, LabelDto, ProjectMemberDto, SectionDto, TaskDto, TaskListDto, TaskStatusDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { taskKey } from '../../platform/taskKeys.js';
import type { ExportColumn, ExportGroup, ExportModel } from '../../platform/viewExport.js';
import { eventLabels, eventsKey, fieldText } from '../project/fieldView.js';
import { contactNamesKey } from '../project/contactNames.js';
import { api } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { priorityName } from '../project/Labels.js';
import { listName } from '../project/structureActions.js';

/**
 * 0.201.0: Aufgaben als Export – gleiche Zellwerte für Liste, Board, Tabelle, Kalender und Zeitachse. Nur Text; Namen
 * früherer Mitglieder über `formerName`.
 */
export interface TaskCtx {
  projectKey: string;
  statuses: TaskStatusDto[];
  members: ProjectMemberDto[];
  labels: LabelDto[];
  lists: TaskListDto[];
  sections: SectionDto[];
  fields: CustomFieldDto[];
  formerName?: (id: string) => string | undefined;
  /** ADR 0239: Namen von Personen ohne Konto und Termine für Felder (siehe `fieldNames`) */
  contacts?: ReadonlyMap<string, string>;
  events?: ReadonlyMap<string, string>;
}

/**
 * ADR 0239: Namen für Personen- und Terminfelder vor dem Export laden – im Export stehen Namen statt IDs. Ohne Recht
 * (Werkzeug ausgeblendet) bleibt es beim neutralen Platzhalter.
 */
export async function fieldNames(projectId: string, fields: CustomFieldDto[]): Promise<Pick<TaskCtx, 'contacts' | 'events'>> {
  const out: Pick<TaskCtx, 'contacts' | 'events'> = {};
  const [contacts, events] = await Promise.all([
    fields.some((f) => f.kind === 'person' && f.source) ? queryClient.fetchQuery({ queryKey: contactNamesKey(projectId), queryFn: async () => (await api.get<{ items: ContactNameDto[] }>(`/api/projects/${projectId}/contact-names`)).items, staleTime: 15_000 }).catch(() => null) : null,
    fields.some((f) => f.kind === 'event') ? queryClient.fetchQuery({ queryKey: eventsKey(projectId), queryFn: () => api.get<EventListDto>(`/api/projects/${projectId}/events`), staleTime: 30_000 }).catch(() => null) : null,
  ]);
  if (contacts) out.contacts = new Map(contacts.map((c) => [c.id, c.name]));
  if (events) out.events = eventLabels(events);
  return out;
}

export const day = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');

/** Spalten der Tabelle (gleiche Schlüssel wie `TABLE_COLUMNS`) plus eigene Felder `f:<id>` */
export function taskColumn(key: string, ctx: TaskCtx): ExportColumn {
  if (key.startsWith('f:')) {
    const f = ctx.fields.find((x) => `f:${x.id}` === key);
    return { label: f?.name ?? '', width: 18, ...(f?.kind === 'number' ? { align: 'right' as const } : {}) };
  }
  const width: Record<string, number> = { key: 10, title: 44, status: 16, list: 20, section: 18, assignees: 24, due: 12, start: 12, priority: 11, labels: 20, progress: 10, created: 12, updated: 12, done: 12 };
  const nowrap = ['key', 'due', 'start', 'created', 'updated', 'done', 'progress'].includes(key);
  return { ...(nowrap ? { nowrap } : {}), label: key === 'section' ? t('export.colSection') : key === 'done' ? t('export.colDone') : t(`table.col.${key}` as MessageKey), width: width[key] ?? 16 };
}

export function taskCell(x: TaskDto, key: string, ctx: TaskCtx): string {
  const name = (id: string) => ctx.members.find((m) => m.userId === id)?.name ?? ctx.formerName?.(id) ?? '';
  switch (key) {
    case 'key':
      return x.number ? taskKey(ctx.projectKey, x.number) : '';
    case 'title':
      return x.title;
    case 'status':
      return ctx.statuses.find((s) => s.id === x.statusId)?.name ?? '';
    case 'list': {
      const l = ctx.lists.find((y) => y.id === x.listId);
      return l ? listName(l) : '';
    }
    case 'section':
      return ctx.sections.find((s) => s.id === x.sectionId)?.name ?? '';
    case 'assignees':
      return x.assigneeIds.map(name).filter(Boolean).join(', ');
    case 'due':
      return day(x.dueDate);
    case 'start':
      return day(x.startDate);
    case 'priority':
      return x.priority ? priorityName(x.priority) : '';
    case 'labels':
      return x.labelIds.map((id) => ctx.labels.find((l) => l.id === id)?.name).filter(Boolean).join(', ');
    case 'progress': {
      const total = x.subtaskCount + x.checklistCount;
      return total ? `${x.subtaskDone + x.checklistDone}/${total}` : '';
    }
    case 'created':
      return day(x.createdAt);
    case 'updated':
      return day(x.updatedAt);
    case 'done':
      return day(x.completedAt);
    default:
      if (key.startsWith('f:')) {
        const f = ctx.fields.find((y) => `f:${y.id}` === key);
        return f ? fieldText(f, x.fields?.[f.id], ctx.members, ctx.contacts, ctx.events) : '';
      }
      return '';
  }
}

/** „Bereich: …“ für den Kopf – mit Hinweis, ob Unterbereiche einbezogen sind */
export function areaScopeText(areas: AreaDto[], filter: string): string | null {
  if (!areas.length || filter === 'alle') return areas.length ? t('export.scopeAll') : null;
  if (filter === 'allgemein') return t('export.scopeArea', { name: t('areas.general') });
  const exact = filter.endsWith('!');
  const id = exact ? filter.slice(0, -1) : filter;
  const a = areas.find((x) => x.id === id);
  if (!a) return null;
  const sub = areas.some((x) => x.parentId === id);
  return t('export.scopeArea', { name: a.name }) + (sub ? ` · ${t(exact ? 'export.scopeExact' : 'export.scopeWithSub')}` : '');
}

/** Liste/Board: Spalten wie in der Liste sichtbar; Gruppen je Liste (Liste) bzw. je Status (Board) */
export function listExport(o: {
  view: 'liste' | 'board';
  ctx: TaskCtx;
  lists: TaskListDto[];
  open: TaskDto[];
  done: TaskDto[];
  showDone: boolean;
  scope: string[];
}): ExportModel {
  const { ctx } = o;
  const all = [...o.open, ...(o.view === 'board' || o.showDone ? o.done : [])];
  const has = (k: string) => all.some((x) => taskCell(x, k, ctx) !== '');
  const keys = ['key', 'title', ...(o.view === 'board' && o.lists.length > 1 ? ['list'] : []), ...(o.view === 'liste' ? ['status'] : []), ...(has('section') ? ['section'] : []), 'assignees', 'due', 'priority', ...(has('labels') ? ['labels'] : []), ...(o.view === 'liste' && o.showDone && o.done.length ? ['done'] : [])];
  const row = (x: TaskDto) => keys.map((k) => taskCell(x, k, ctx));
  let groups: ExportGroup[];
  if (o.view === 'board') {
    const statuses = [...ctx.statuses].sort((a, b) => (a.position < b.position ? -1 : 1));
    groups = statuses.map((s) => ({ title: s.name, rows: all.filter((x) => x.statusId === s.id).map(row) })).filter((g) => g.rows.length);
  } else {
    groups = o.lists.map((l) => ({ title: o.lists.length > 1 || l.name ? listName(l) : undefined, rows: o.open.filter((x) => x.listId === l.id).map(row) }));
    if (o.showDone && o.done.length) groups.push({ title: t('export.doneGroup'), rows: o.done.map(row) });
  }
  return { title: t('tools.tasks'), scope: o.scope, columns: keys.map((k) => taskColumn(k, ctx)), groups, file: t('tools.tasks') };
}

/** Listenname wie angezeigt (die erste, unbenannte Liste heißt „Aufgaben“) */
export const listLabel = (l: TaskListDto) => listName(l);
