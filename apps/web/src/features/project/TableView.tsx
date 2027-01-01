import { useContactNames } from './contactNames.js';
import { completionAfterStatus } from './taskActions.js';
import { viewportHeight } from '../../platform/pointer.js';
import { FilterBar } from '../../ui/Tool.js';
import { memo, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, Columns3, Plus, Search, X } from 'lucide-react';
import { DoneToggle } from './DoneControl.js';
import { TableAdd, type TablePreset } from './TableAdd.js';
import { AccentBar, TaskCover } from './Cover.js';
import { PRIORITIES } from '@werft/domain';
import type { CustomFieldDto, LabelDto, ProjectMemberDto, TableDue, TableSort, TaskDto, TaskListDto, TaskStatusDto, ViewFilters } from '@werft/contracts';
import { taskKey } from '../../platform/taskKeys.js';
import { BLANK, BUILTIN, toPrefs, type Filters } from './savedViews.js';
import { takeRequestedView, ViewsBar } from './ViewsBar.js';
import { formatDue, formatDueAt, formatWhen, t, today, type MessageKey, locale } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { applyOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { outbox } from '../../platform/sync.js';
import { keys, queryClient, useTaskTable } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { storage } from '../../platform/storage.js';
import { Popover } from '../../ui/Popover.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { LabelChip, priorityName } from './Labels.js';
import { eventLabel, FieldValueView, useProjectEvents } from './Fields.js';
import { setFieldValues } from './fieldActions.js';
import { Avatar, MilestoneMark } from './Pickers.js';
import { ContactChips, useTaskContacts } from './taskContacts.js';
import { SelectionBar } from './SelectionBar.js';
import { selection, useSelected } from './selection.js';
import { listName } from './structureActions.js';
import { changeTask } from './taskUndo.js';
import PickerPanel from './PickerPanels.js';
import type { PickerKind } from './Pickers.js';
import { SAVED_EVENT, type SavedDetail } from '../../platform/saved.js';
import { toast } from '../../platform/toast.js';
import { api } from '../../platform/api.js';
import { useExportSource } from '../../platform/viewExport.js';
import { AreaOriginChip, AreaOriginContext } from '../areas/areaOrigin.js';
import { useContext } from 'react';
import type { TaskTablePageDto } from '@werft/contracts';

/**
 * Table (P16): third view of the same tasks. Sort and filter the server (correctly also for 10,000 tasks);
 * column selection, sorting and filtering the browser remembers per project (personal view); change directly in
 * the cell (status, event, priority) or for many lines about the selection.
 */
export const TABLE_COLUMNS = ['key', 'status', 'list', 'assignees', 'due', 'start', 'priority', 'labels', 'progress', 'created', 'updated'] as const;
type Column = (typeof TABLE_COLUMNS)[number];
const DEFAULT_COLUMNS: Column[] = ['key', 'status', 'assignees', 'due', 'priority', 'labels'];
const SORT_OF: Partial<Record<Column | 'title', TableSort>> = { key: 'number', title: 'title', status: 'status', list: 'list', due: 'due', start: 'start', priority: 'priority', created: 'created', updated: 'updated' };

interface Prefs extends Filters {
  columns: Column[];
  /** P18: your custom fields appear as columns until you hide them */
  hiddenFields: string[];
  /** P25: selected view (“all”, “my” or ID of a saved) */
  view: string;
  /** W05: personal column order ()`status`, `f:<Feld>`, widths in px, title column fixed */
  order?: string[];
  widths?: Record<string, number>;
  pinTitle?: boolean;
}
const NO_FILTERS = { status: '', assignee: '', label: '', priority: '', due: '' as const, field: '', milestones: false, blocked: false, urgent: false, contact: '', role: '', sort: 'position' as const, dir: 'asc' as const, done: false };
const prefsKey = (projectId: string) => `werft.table.${projectId}`;

export function TableView({
  projectId,
  lists,
  allLists,
  statuses,
  members,
  labels,
  fields,
  listFilter,
  onOpen,
  meId,
  projectKey,
  full = true,
  preferenceKey = projectId,
}: {
  /** Stage E: build staggered – first the visible lines, the rest in the next run (like the list) */
  full?: boolean;
  preferenceKey?: string;
  projectId: string;
  lists: TaskListDto[];
  allLists: TaskListDto[];
  statuses: TaskStatusDto[];
  members: ProjectMemberDto[];
  labels: LabelDto[];
  fields: CustomFieldDto[];
  /** Range selection (P14): only these lists; zero = all */
  listFilter: string[] | null;
  onOpen: (id: string) => void;
  meId: string;
  /** P25: Abbreviation for the column ‘No’ */
  projectKey: string;
}) {
  const rights = useRights();
  const [prefs, setPrefs] = useState<Prefs>(() => {
    const saved = storage.get<Partial<Prefs>>(prefsKey(preferenceKey));
    // P25: who opens the table here for the first time starts with “My tasks” (if there are several in the project)
    const start = !saved && members.length > 1 ? { ...toPrefs({ assignee: 'me' }, meId), view: BUILTIN.mine } : { view: BUILTIN.all };
    const base = { columns: allLists.length > 1 ? [...DEFAULT_COLUMNS, 'list'] : DEFAULT_COLUMNS, hiddenFields: [], ...BLANK, ...start, ...(saved ?? {}) } as Prefs;
    // Older saved column selection: “No.”
    if (saved?.columns && !saved.view && !saved.columns.includes('key')) base.columns = ['key', ...saved.columns];
    return base;
  });
  const update = (p: Partial<Prefs>) =>
    setPrefs((old) => {
      const next = { ...old, ...p };
      storage.set(prefsKey(preferenceKey), next);
      return next;
    });
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);

  // ADR 0227: Participants for filters (only those involved in tasks) and roles in the applicable spelling
  const involved = useTaskContacts(projectId);
  const involvedContacts = useMemo(() => [...new Map(involved.items.map((c) => [c.contactId, { id: c.contactId, name: c.name }])).values()].sort((a, b) => a.name.localeCompare(b.name, locale)), [involved.items]);
  const involvedRoles = useMemo(() => [...new Map(involved.items.flatMap((c) => c.roles).map((r) => [r.toLocaleLowerCase(locale), r])).values()].sort((a, b) => a.localeCompare(b, locale)), [involved.items]);
  const qs = useMemo(() => {
    const p = new URLSearchParams({ sort: prefs.sort, dir: prefs.dir, state: prefs.done ? 'all' : 'open', today: today() });
    if (q) p.set('q', q);
    if (prefs.status) p.set('status', prefs.status);
    if (prefs.assignee) p.set('assignee', prefs.assignee);
    if (prefs.label && labels.some((l) => l.id === prefs.label)) p.set('label', prefs.label);
    if (prefs.priority) p.set('priority', prefs.priority);
    if (prefs.due) p.set('due', prefs.due);
    if (prefs.milestones) p.set('milestone', '1');
    if (prefs.blocked) p.set('blocked', '1');
    if (prefs.urgent) p.set('urgent', '1');
    // ADR 0227: Participants – only with personal data rights (otherwise the server ignores the filter anyway)
    if (involved.allowed && prefs.contact && (prefs.contact === 'none' || involvedContacts.some((c) => c.id === prefs.contact))) p.set('contact', prefs.contact);
    if (involved.allowed && prefs.role && involvedRoles.includes(prefs.role)) p.set('role', prefs.role);
    if (prefs.field && fields.some((f) => prefs.field.startsWith(`${f.id}:`))) p.set('field', prefs.field);
    if (listFilter) p.set('lists', listFilter.length ? listFilter.join(',') : '00000000-0000-0000-0000-000000000000');
    return p.toString();
  }, [prefs, q, labels, fields, listFilter, involved.allowed, involvedContacts, involvedRoles]);
  const table = useTaskTable(projectId, qs);
  const pending = useOutboxEntries(outbox, projectId);
  const server = useMemo(() => table.data?.pages.flatMap((p) => p.items) ?? [], [table.data]);
  // Overlay only changes and removal – new appears in the right place after reloading
  const rows = useMemo(() => applyOverlays(server, pending.filter((e) => e.overlay?.type === 'patch' || e.overlay?.type === 'remove')), [server, pending]);
  const total = table.data?.pages[0]?.total ?? 0;

  // AF18: While editing in the table (focus on a cell or its selection window), order remains
  // and lines are standing – a line does not disappear in the middle of the input just because sorting or filtering it now
  // Then the table takes over the server status and says which rows left the filter.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const editing = useEditingWithin(bodyRef);
  const stable = useRef<{ ids: string[]; byId: Map<string, TaskDto>; qs: string }>({ ids: [], byId: new Map(), qs: '' });
  const { shown, left } = useMemo(() => {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const prev = stable.current;
    // New sorting or new filter applies immediately – only what wanders through your own processing remains
    if (!editing || !prev.ids.length || prev.qs !== qs) return { shown: rows, left: NO_LEFT };
    const out: TaskDto[] = [];
    const gone = new Set<string>();
    for (const id of prev.ids) {
      const now = byId.get(id);
      if (now) out.push(now);
      else if (prev.byId.has(id)) {
        // latest known state (own change is confirmed, the buffer has it)
        out.push(queryClient.getQueryData<TaskDto>(keys.task(projectId, id)) ?? prev.byId.get(id)!);
        gone.add(id);
      }
    }
    const known = new Set(prev.ids);
    for (const r of rows) if (!known.has(r.id)) out.push(r);
    return { shown: out, left: gone };
  }, [rows, editing, qs]);
  useEffect(() => {
    // Placeholders (nor the lines of the previous filter) do not count as the status of this filter
    stable.current = { ids: shown.map((r) => r.id), byId: new Map(shown.map((r) => [r.id, r])), qs: table.isPlaceholderData ? '' : qs };
  }, [shown, qs, table.isPlaceholderData]);
  // Finished editing: explain what left the filter
  const lastLeft = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (editing) {
      lastLeft.current = new Map(shown.filter((r) => left.has(r.id)).map((r) => [r.id, r.title]));
      return;
    }
    const gone = [...lastLeft.current.keys()].filter((id) => !rows.some((r) => r.id === id));
    const titles = lastLeft.current;
    lastLeft.current = new Map();
    if (gone.length === 1) toast(t('table.leftOne', { title: titles.get(gone[0]!) ?? '' }));
    else if (gone.length > 1) toast(t('table.leftMany', { n: gone.length }));
  }, [editing, left, rows, shown]);
  // AF18: briefly highlight stored values (only own, confirmed changes)
  const [saved, setSaved] = useState<(SavedDetail & { at: number }) | null>(null);
  useEffect(() => {
    const on = (e: Event) => setSaved({ ...(e as CustomEvent<SavedDetail>).detail, at: Date.now() });
    window.addEventListener(SAVED_EVENT, on);
    return () => window.removeEventListener(SAVED_EVENT, on);
  }, []);
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(null), 1600);
    return () => clearTimeout(id);
  }, [saved]);

  const byStatus = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses]);
  const byList = useMemo(() => new Map(allLists.map((l) => [l.id, l])), [allLists]);
  const byMember = useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);
  const byLabel = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const shownFields = useMemo(() => fields.filter((f) => !prefs.hiddenFields.includes(f.id)), [fields, prefs.hiddenFields]);
  const ctx = useRef<RowCtx>({ statuses, byStatus, byList, byMember, byLabel, onOpen, edit: rights.edit, fields: shownFields, members, projectKey, labels });
  ctx.current = { statuses, byStatus, byList, byMember, byLabel, onOpen, edit: rights.edit, fields: shownFields, members, projectKey, labels };
  // Redraw lines when fields or members change (lines are memo)
  const fieldsKey = shownFields.map((f) => `${f.id}.${f.version}`).join() + JSON.stringify(members.map(m => [m.userId, m.name, m.image])) + projectKey;
  const filterable = fields.filter((f) => f.kind === 'select' || f.kind === 'person' || f.kind === 'checkbox' || f.kind === 'event');
  // ADR 0238: People without an account in person fields
  const contactNames = useContactNames(projectId, fields.some((f) => f.kind === 'person' && !!f.source));
  // ADR 0239: Dates for event fields
  const projectEvents = useProjectEvents(projectId, fields.some((f) => f.kind === 'event'));
  // Selection applies only to visible lines
  useEffect(() => () => selection.clear(), [qs]);

  // Do not show empty columns (Rule R2): labels only if there are any
  const shownColumns = useMemo(() => prefs.columns.filter((c) => c !== 'labels' || labels.length > 0), [prefs.columns, labels.length]);
  // W05: what the filter clearly specifies (only valid values; “nobody”/“without” and term filters specifies nothing)
  const preset = useMemo<TablePreset>(() => ({
    assigneeId: prefs.assignee && prefs.assignee !== 'none' && members.some((m) => m.userId === prefs.assignee) ? prefs.assignee : null,
    statusId: prefs.status && statuses.some((s) => s.id === prefs.status) ? prefs.status : null,
    priority: /^[1-4]$/.test(prefs.priority) ? Number(prefs.priority) : null,
    labelId: prefs.label && labels.some((l) => l.id === prefs.label) ? prefs.label : null,
  }), [prefs.assignee, prefs.status, prefs.priority, prefs.label, members, statuses, labels]);
  const addRef = useRef<HTMLInputElement>(null);
  // W05: visible columns (without “No”) in personal order – built-in and custom fields in common
  const colKeys = useMemo(() => {
    const natural = [...TABLE_COLUMNS.filter((c) => c !== 'key' && shownColumns.includes(c)), ...shownFields.map((f) => `f:${f.id}`)];
    const order = prefs.order ?? [];
    const pos = (k: string) => (order.includes(k) ? order.indexOf(k) : 1000 + natural.indexOf(k));
    return natural.sort((a, b) => pos(a) - pos(b));
  }, [shownColumns, shownFields, prefs.order]);
  const widths = prefs.widths ?? {};
  const moveCol = (key: string, dir: -1 | 1) => {
    const i = colKeys.indexOf(key), j = i + dir;
    if (i < 0 || j < 0 || j >= colKeys.length) return;
    const next = [...colKeys];
    [next[i], next[j]] = [next[j]!, next[i]!];
    update({ order: next });
  };
  const setWidth = (key: string, w: number | null) => {
    const next = { ...widths };
    if (w === null) delete next[key];
    else next[key] = Math.max(64, Math.min(600, Math.round(w)));
    update({ widths: next });
  };
  const colName = (k: string) => (k.startsWith('f:') ? (fields.find((f) => `f:${f.id}` === k)?.name ?? '') : t(`table.col.${k}` as MessageKey));
  const sortKey = (Object.entries(SORT_OF).find(([, v]) => v === prefs.sort)?.[0] ?? (prefs.sort.startsWith('f:') ? prefs.sort : null));
  const sortDescriptionId = useId();
  const sortLabel = sortKey && colName(sortKey);
  const tieLabel = prefs.sort === 'number' ? null
    : prefs.sort === 'list' ? t('table.tiePosition')
    : prefs.sort === 'status' || prefs.sort.startsWith('f:') ? t('table.tieList')
    : t('table.tieNumber');
  const emptyLast = ['due', 'start', 'priority'].includes(prefs.sort) || prefs.sort.startsWith('f:');
  // 0.201.0: “Export view” – visible columns in their own order, same filter/search/sorting; all
  // Corresponding lines (not just the already loaded pages)
  const areaCtx = useContext(AreaOriginContext);
  const field = prefs.field ? fields.find((f) => prefs.field.startsWith(`${f.id}:`)) : undefined;
  const value = prefs.field.split(':')[1] ?? '';
  const event = field?.kind === 'event' ? projectEvents.data?.items.find(e => e.id === value) : undefined;
  const fieldValue = value === 'none' ? t('fields.filterNone')
    : field?.kind === 'checkbox' ? t('fields.yes')
    : field?.kind === 'select' ? field.options.find(o => o.id === value)?.name
    : field?.kind === 'person' ? (field.source === 'contacts' ? contactNames.data?.find(c => c.id === value)?.name : byMember.get(value))
    : event ? eventLabel(event) : undefined;
  const filters = [
    prefs.status && byStatus.get(prefs.status)?.name,
    prefs.assignee && [t('table.assignee'), prefs.assignee === 'none' ? t('table.nobody') : byMember.get(prefs.assignee)].filter(Boolean).join(' — '),
    prefs.due && t(`table.due.${prefs.due}` as MessageKey),
    prefs.priority && (prefs.priority === 'none' ? t('priority.none') : priorityName(Number(prefs.priority))),
    prefs.label && byLabel.get(prefs.label)?.name,
    fieldValue && field ? [field.name, fieldValue].join(' — ') : field?.name,
    prefs.milestones && t('milestone.only'),
    prefs.blocked && t('table.blocked'),
    prefs.urgent && t('table.urgent'),
    involved.allowed && prefs.contact && (prefs.contact === 'none' ? t('contacts.none') : involvedContacts.find((c) => c.id === prefs.contact)?.name),
    involved.allowed && prefs.role && t('contacts.roleIs', { role: prefs.role }),
    prefs.done && t('table.showDone'),
  ].filter((x): x is string => !!x);
  useExportSource(async () => {
    const m = await import('../export/taskExport.js');
    const items: TaskDto[] = [];
    for (let offset = 0; ; ) {
      const page = await api.get<TaskTablePageDto>(`/api/projects/${projectId}/table?${qs}&limit=100&offset=${offset}`);
      items.push(...page.items);
      offset += page.items.length;
      if (!page.items.length || offset >= page.total) break;
    }
    const ctx = { projectKey, statuses, members, labels, lists: allLists, sections: [], fields, ...(await m.fieldNames(projectId, fields)) };
    const keys = [...(shownColumns.includes('key') ? ['key'] : []), 'title', ...colKeys];
    const scope = [
      areaCtx ? m.areaScopeText(areaCtx.areas, areaCtx.selected) : null,
      t('export.scopeView', { name: t('view.table') }),
      q ? t('export.scopeSearch', { q }) : null,
      filters.length ? t('export.scopeFilters', { list: filters.join(', ') }) : null,
      prefs.sort !== 'position' && sortKey ? t('export.scopeSort', { name: `${colName(sortKey)}${prefs.dir === 'desc' ? ' ↓' : ' ↑'}` }) : null,
    ].filter((x): x is string => !!x);
    return { title: t('tools.tasks'), scope, columns: keys.map((k) => m.taskColumn(k, ctx)), groups: [{ rows: items.map((x) => keys.map((k) => m.taskCell(x, k, ctx))) }], file: `${t('tools.tasks')} ${t('view.table')}` };
  });
  const activeFilters = [q, prefs.status, prefs.assignee, prefs.label, prefs.priority, prefs.due, prefs.field, prefs.milestones, prefs.blocked, prefs.urgent, involved.allowed && prefs.contact, involved.allowed && prefs.role].filter(Boolean).length;
  const filtered = activeFilters > 0;
  const resetFilters = () => {
    setText('');
    setQ('');
    update({ ...NO_FILTERS, view: BUILTIN.all });
  };
  const emptyMatch = filtered && table.isSuccess && !table.isPlaceholderData && total === 0;
  const scopeQuery = new URLSearchParams(qs);
  for (const key of Array.from(scopeQuery.keys())) {
    if (!['sort', 'dir', 'state', 'today', 'lists'].includes(key)) scopeQuery.delete(key);
  }
  const scopeTable = useTaskTable(projectId, scopeQuery.toString(), emptyMatch, false);
  const hiddenCount = scopeTable.data?.pages[0]?.total;
  const sortBy = (col: Column | 'title' | `f:${string}`) => {
    const s = col.startsWith('f:') ? (col as TableSort) : SORT_OF[col as Column | 'title'];
    if (!s) return;
    if (prefs.sort === s) update(prefs.dir === 'asc' ? { dir: 'desc' } : { sort: 'position', dir: 'asc' });
    else update({ sort: s, dir: 'asc' });
  };
  const th = (col: Column | 'title' | `f:${string}`, label: string, cls = '') => {
    const s = col.startsWith('f:') ? (col as TableSort) : SORT_OF[col as Column | 'title'];
    const active = s && prefs.sort === s;
    const w = widths[col];
    const pin = col === 'title' && prefs.pinTitle;
    return (
      <th key={col} scope="col" aria-sort={active ? (prefs.dir === 'asc' ? 'ascending' : 'descending') : undefined} data-col={col} style={w ? { width: w, minWidth: w, maxWidth: w } : undefined} className={`group/th relative px-2 py-1 text-left font-medium whitespace-nowrap ${pin ? PIN_CLS + ' bg-zinc-50 dark:bg-zinc-900' : ''} ${cls}`}>
        <button type="button" aria-describedby={active ? sortDescriptionId : undefined} onClick={() => sortBy(col)} className="inline-flex min-h-9 max-w-full items-center gap-1 rounded px-1 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <span className="truncate">{label}</span>
          {active && (prefs.dir === 'asc' ? <ArrowUp className="size-3.5" aria-hidden /> : <ArrowDown className="size-3.5" aria-hidden />)}
        </button>
        <ResizeHandle label={label} width={w} onWidth={(x) => setWidth(col, x)} />
      </th>
    );
  };

  // P25: Apply selected view (built in or saved); columns remain personal
  const applyView = (id: string, filters: ViewFilters) => {
    setText(filters.q ?? '');
    update({ ...toPrefs(filters, meId), view: id });
  };
  useEffect(() => {
    const onReq = (e: Event) => {
      const d = (e as CustomEvent<{ projectId: string; id: string; filters: ViewFilters }>).detail;
      if (d.projectId === projectId) applyView(d.id, d.filters);
    };
    window.addEventListener('werft:view', onReq);
    const onSaved = (e: Event) => {
      const d = (e as CustomEvent<{ temp: string; id: string }>).detail;
      setPrefs((old) => {
        if (old.view !== d.temp) return old;
        const next = { ...old, view: d.id };
        storage.set(prefsKey(preferenceKey), next);
        return next;
      });
    };
    window.addEventListener('werft:view-saved', onSaved);
    const pending = takeRequestedView(projectId);
    if (pending) applyView(pending.id, pending.filters);
    return () => {
      window.removeEventListener('werft:view', onReq);
      window.removeEventListener('werft:view-saved', onSaved);
    };
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-3">
      <ViewsBar projectId={projectId} meId={meId} prefs={prefs} q={q} guest={rights.guest} solo={members.length < 2} onApply={applyView} />
      <div role="search" aria-label={t('table.filters')} className="section-toolbar flex-col items-stretch gap-3" data-table-toolbar="">
        {/* ADR 0132: Search above, columns and the main action; including the filters as a separate group */}
        <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('table.search')} aria-label={t('table.search')} className="w-full pl-8" />
        </div>
        <ColumnPicker
          columns={prefs.columns}
          onChange={(columns) => update({ columns })}
          fields={fields}
          hidden={prefs.hiddenFields}
          onFields={(hiddenFields) => update({ hiddenFields })}
          order={colKeys}
          name={colName}
          onMove={moveCol}
          pinTitle={!!prefs.pinTitle}
          onPin={(pinTitle) => update({ pinTitle })}
          onResetLayout={prefs.order || prefs.widths || prefs.pinTitle ? () => update({ order: undefined, widths: undefined, pinTitle: false }) : undefined}
        />
        {rights.edit && (
          <Button
            variant="primary"
            onClick={() => {
              addRef.current?.scrollIntoView({ block: 'nearest' });
              addRef.current?.focus();
            }}
          >
            <Plus className="size-4" aria-hidden /> {t('tableAdd.button')}
          </Button>
        )}
        </div>
        <FilterBar label={t('table.filterGroup')} active={activeFilters} onReset={resetFilters} result={table.isPending ? t('common.loading') : total === 1 ? t('table.countOne') : t('table.count', { n: total })}>
        <Select aria-label={t('table.status')} value={prefs.status} onChange={(e) => update({ status: e.target.value })}>
          <option value="">{t('table.allStatus')}</option>
          {statuses.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        {members.length > 1 && (
          <Select aria-label={t('table.assignee')} value={prefs.assignee} onChange={(e) => update({ assignee: e.target.value })}>
            <option value="">{t('table.allPeople')}</option>
            <option value="none">{t('table.nobody')}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        )}
        {/* ADR 0227: Participants without an account – only with personal data rights and as soon as there are any (R2) */}
        {involved.allowed && involvedContacts.length > 0 && (
          <Select aria-label={t('contacts.filter')} value={prefs.contact} onChange={(e) => update({ contact: e.target.value })} data-filter-contact="">
            <option value="">{t('contacts.all')}</option>
            <option value="none">{t('contacts.none')}</option>
            {involvedContacts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {involved.allowed && involvedRoles.length > 1 && (
          <Select aria-label={t('contacts.role')} value={prefs.role} onChange={(e) => update({ role: e.target.value })} data-filter-role="">
            <option value="">{t('contacts.anyRole')}</option>
            {involvedRoles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        )}
        <Select aria-label={t('table.due')} value={prefs.due} onChange={(e) => update({ due: e.target.value as Prefs['due'] })}>
          <option value="">{t('table.allDue')}</option>
          {(['overdue', 'today', 'week', 'any', 'none'] as const).map((d) => (
            <option key={d} value={d}>
              {t(`table.due.${d}`)}
            </option>
          ))}
        </Select>
        <Select aria-label={t('priority.title')} value={prefs.priority} onChange={(e) => update({ priority: e.target.value })}>
          <option value="">{t('table.allPriorities')}</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={String(p)}>
              {priorityName(p)}
            </option>
          ))}
          <option value="none">{t('priority.none')}</option>
        </Select>
        {labels.length > 0 && (
          <Select aria-label={t('labels.title')} value={prefs.label} onChange={(e) => update({ label: e.target.value })}>
            <option value="">{t('table.allLabels')}</option>
            {labels.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        )}
        {filterable.length > 0 && (
          <Select aria-label={t('fields.title')} value={prefs.field} onChange={(e) => update({ field: e.target.value })}>
            <option value="">{t('table.allFields')}</option>
            {filterable.map((f) => (
              <optgroup key={f.id} label={f.name}>
                {f.kind === 'select' && f.options.map((o) => <option key={o.id} value={`${f.id}:${o.id}`}>{`${f.name}: ${o.name}`}</option>)}
                {f.kind === 'person' && f.source !== 'contacts' && members.map((m) => <option key={m.userId} value={`${f.id}:${m.userId}`}>{`${f.name}: ${m.name}`}</option>)}
                {f.kind === 'person' && f.source && (contactNames.data ?? []).map((c) => <option key={c.id} value={`${f.id}:${c.id}`}>{`${f.name}: ${c.name}`}</option>)}
                {f.kind === 'event' && (projectEvents.data?.items ?? []).map((e) => <option key={e.id} value={`${f.id}:${e.id}`}>{`${f.name}: ${eventLabel(e)}`}</option>)}
                {f.kind === 'checkbox' && <option value={`${f.id}:true`}>{`${f.name}: ${t('fields.yes')}`}</option>}
                <option value={`${f.id}:none`}>{`${f.name}: ${t('fields.filterNone')}`}</option>
              </optgroup>
            ))}
          </Select>
        )}
        {/* only if there are milestones (Rule R2) */}
        {(prefs.milestones || rows.some((r) => r.milestone)) && (
        <label className="flex min-h-11 items-center gap-2 px-1 text-sm">
          <input type="checkbox" checked={prefs.milestones} onChange={(e) => update({ milestones: e.target.checked })} /> {t('milestone.only')}
        </label>
        )}
        {/* Audit 0.36 F07: Entries from “Needs attention” – only visible, as long as set */}
        {prefs.blocked && (
          <label className="flex min-h-11 items-center gap-2 px-1 text-sm">
            <input type="checkbox" checked onChange={() => update({ blocked: false })} /> {t('table.blocked')}
          </label>
        )}
        {prefs.urgent && (
          <label className="flex min-h-11 items-center gap-2 px-1 text-sm">
            <input type="checkbox" checked onChange={() => update({ urgent: false })} /> {t('table.urgent')}
          </label>
        )}
        <label className="flex min-h-11 items-center gap-2 px-1 text-sm">
          <input type="checkbox" checked={prefs.done} onChange={(e) => update({ done: e.target.checked })} /> {t('table.showDone')}
        </label>
        </FilterBar>
      </div>
      <div id={sortDescriptionId} role="status" aria-atomic="true" className="text-sm text-zinc-600 empty:sr-only dark:text-zinc-400">
        {sortLabel && [
          t(prefs.dir === 'asc' ? 'table.orderAsc' : 'table.orderDesc', { name: sortLabel }),
          emptyLast && t('table.emptyLast'),
          tieLabel,
        ].filter(Boolean).join(' ')}
      </div>
      <div className="relative overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="w-full min-w-max border-collapse text-sm">
          <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
            <tr>
              {!rights.guest && (
                <th scope="col" className="w-10 px-2">
                  <span className="sr-only">{t('table.select')}</span>
                </th>
              )}
              <th scope="col" className="w-11 px-1">
                <span className="sr-only">{t('table.col.done')}</span>
                <Check className="mx-auto size-4" aria-hidden />
              </th>
              {shownColumns.includes('key') && th('key', t('table.col.key'))}
              {th('title', t('table.col.title'), widths.title ? '' : prefs.pinTitle ? 'sm:min-w-56' : 'min-w-56')}
              {colKeys.map((k) => th(k as Column | `f:${string}`, colName(k)))}
            </tr>
          </thead>
          <tbody ref={bodyRef}>
            {(full ? shown : shown.slice(0, Math.ceil(viewportHeight() / 40) + 6)).map((task) => (
              <TableRow
                key={task.id}
                task={task}
                columns={shownColumns}
                colKeys={colKeys.join('|')}
                widths={JSON.stringify(widths)}
                pinTitle={!!prefs.pinTitle}
                ctx={ctx}
                selectable={!rights.guest}
                labelsKnown={labels.length > 0}
                fieldsKey={fieldsKey}
                left={left.has(task.id)}
                saved={saved?.taskId === task.id ? `${saved.fields.join(',')}@${saved.at}` : null}
              />
            ))}
          </tbody>
        </table>
        {table.isSuccess && !rows.length && !table.isPlaceholderData && (
          <div className="space-y-2 p-6 text-center text-sm" role="status">
            <p>{filtered ? t('table.noMatch') : t('task.empty')}</p>
            {filtered && <>
              <p className="break-words">{[q && t('export.scopeSearch', { q }), ...filters].filter(Boolean).join(' · ')}</p>
              {hiddenCount !== undefined && <p>{t('table.hiddenCount', { n: hiddenCount })}</p>}
              <button type="button" className="text-accent underline" onClick={resetFilters}>{t('table.reset')}</button>
            </>}
          </div>
        )}
      </div>
      {table.hasNextPage && (
        <Button variant="ghost" busy={table.isFetchingNextPage} onClick={() => void table.fetchNextPage()}>
          {t('table.more', { n: total - rows.length })}
        </Button>
      )}
      {/* W05: Create without leaving the table – only with right to do so */}
      {rights.edit && (
        <TableAdd
          projectId={projectId}
          lists={lists}
          statuses={statuses}
          members={members}
          labels={labels}
          preset={preset}
          rows={rows}
          filtered={filtered}
          more={!!table.hasNextPage}
          fetching={table.isFetching}
          onOpen={onOpen}
          onReset={resetFilters}
          inputRef={addRef}
        />
      )}
      {!rights.guest && <SelectionBar tasks={rows} members={members} labels={labels} lists={lists} />}
    </div>
  );
}

function ColumnPicker({
  columns,
  onChange,
  fields,
  hidden,
  onFields,
  order,
  name,
  onMove,
  pinTitle,
  onPin,
  onResetLayout,
}: {
  columns: Column[];
  onChange: (c: Column[]) => void;
  fields: CustomFieldDto[];
  hidden: string[];
  onFields: (hidden: string[]) => void;
  order: string[];
  name: (key: string) => string;
  onMove: (key: string, dir: -1 | 1) => void;
  pinTitle: boolean;
  onPin: (on: boolean) => void;
  onResetLayout?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isOn = (k: string) => (k.startsWith('f:') ? !hidden.includes(k.slice(2)) : columns.includes(k as Column));
  const toggle = (k: string, on: boolean) => {
    if (k.startsWith('f:')) onFields(on ? hidden.filter((x) => x !== k.slice(2)) : [...hidden, k.slice(2)]);
    else onChange(on ? [...columns, k as Column] : columns.filter((x) => x !== k));
  };
  const all = [...TABLE_COLUMNS.filter((c) => c !== 'key'), ...fields.map((f) => `f:${f.id}`)];
  const off = all.filter((k) => !order.includes(k));
  const icon = 'grid size-9 shrink-0 place-items-center rounded text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800';
  const row = (k: string, i: number | null) => (
    <li key={k} className="flex min-h-10 items-center gap-1 rounded px-1 text-sm" data-col-option={k}>
      <label className="flex min-h-10 flex-1 items-center gap-2 px-1">
        <input type="checkbox" checked={isOn(k)} onChange={(e) => toggle(k, e.target.checked)} />
        <span className="truncate">{name(k)}</span>
      </label>
      {i !== null && (
        <>
          <button type="button" className={icon} disabled={i === 0} onClick={() => onMove(k, -1)} aria-label={t('table.colLeft', { name: name(k) })} title={t('table.colLeft', { name: name(k) })}>
            <ArrowUp className="size-4 -rotate-90" aria-hidden />
          </button>
          <button type="button" className={icon} disabled={i === order.length - 1} onClick={() => onMove(k, 1)} aria-label={t('table.colRight', { name: name(k) })} title={t('table.colRight', { name: name(k) })}>
            <ArrowDown className="size-4 -rotate-90" aria-hidden />
          </button>
        </>
      )}
    </li>
  );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('table.columns')}
      anchor={
        <Button variant="ghost" onClick={() => setOpen(true)} aria-label={t('table.columns')} title={t('table.columns')}>
          <Columns3 className="size-4" aria-hidden /> <span className="hidden sm:inline">{t('table.columns')}</span>
        </Button>
      }
    >
      <div className="w-72 max-w-full space-y-2 p-1">
        <p className="px-2 text-xs text-zinc-500">{t('table.colsPersonal')}</p>
        <label className="flex min-h-10 items-center gap-2 rounded px-2 text-sm">
          <input type="checkbox" checked={columns.includes('key')} onChange={(e) => toggle('key', e.target.checked)} />
          {t('table.col.key')}
        </label>
        <label className="flex min-h-10 items-center gap-2 rounded px-2 text-sm">
          <input type="checkbox" checked={pinTitle} onChange={(e) => onPin(e.target.checked)} />
          {t('table.pinTitle')}
        </label>
        <ol aria-label={t('table.colsShown')} className="border-t border-zinc-200 pt-1 dark:border-zinc-700">
          {order.map((k, i) => row(k, i))}
        </ol>
        {off.length > 0 && (
          <ul aria-label={t('table.colsHidden')} className="border-t border-zinc-200 pt-1 dark:border-zinc-700">
            {off.map((k) => row(k, null))}
          </ul>
        )}
        {onResetLayout && (
          <Button variant="ghost" onClick={onResetLayout}>
            {t('table.resetLayout')}
          </Button>
        )}
      </div>
    </Popover>
  );
}

/** W05: Column width – drag (pointer) or arrow left/right (keyboard); double click resets */
function ResizeHandle({ label, width, onWidth }: { label: string; width?: number; onWidth: (w: number | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // F9: a separator that can be focused needs its current value – without a stored width the drawn one
  const [drawn, setDrawn] = useState(120);
  useEffect(() => {
    if (!width && ref.current?.parentElement) setDrawn(Math.round(ref.current.parentElement.getBoundingClientRect().width));
  }, [width]);
  // Window splitter pattern (role=separator, focusable): no additional button in the column head
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      tabIndex={0}
      aria-label={t('table.resize', { name: label })}
      aria-valuenow={width ? Math.round(width) : drawn}
      aria-valuemin={64}
      aria-valuemax={600}
      title={t('table.resize', { name: label })}
      data-resize=""
      onDoubleClick={() => onWidth(null)}
      onKeyDown={(e) => {
        const cur = width ?? ref.current?.parentElement?.getBoundingClientRect().width ?? 120;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          onWidth(cur + (e.key === 'ArrowRight' ? 24 : -24));
        }
      }}
      onPointerDown={(e) => {
        const th = ref.current?.parentElement;
        if (!th) return;
        e.preventDefault();
        const x0 = e.clientX, w0 = th.getBoundingClientRect().width;
        const move = (ev: PointerEvent) => {
          const w = Math.max(64, Math.min(600, w0 + ev.clientX - x0));
          th.style.width = th.style.minWidth = th.style.maxWidth = `${w}px`;
        };
        const up = (ev: PointerEvent) => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          onWidth(w0 + ev.clientX - x0);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
      className="absolute inset-y-1 right-0 w-2 cursor-col-resize rounded opacity-0 outline-none group-hover/th:opacity-100 hover:bg-[var(--color-accent)]/40 focus-visible:bg-[var(--color-accent)] focus-visible:opacity-100 pointer-coarse:hidden"
    />
  );
}

/** W05: Fixed title column – maximum 45 % wide on the narrow screen to allow for space for editable cells */
const PIN_CLS = 'sticky left-0 z-[1] max-sm:max-w-[45vw] shadow-[1px_0_0_var(--color-zinc-200)] dark:shadow-[1px_0_0_var(--color-zinc-800)]';

interface RowCtx {
  statuses: TaskStatusDto[];
  byStatus: Map<string, TaskStatusDto>;
  byList: Map<string, TaskListDto>;
  byMember: Map<string, string>;
  byLabel: Map<string, LabelDto>;
  onOpen: (id: string) => void;
  edit: boolean;
  fields: CustomFieldDto[];
  members: ProjectMemberDto[];
  projectKey: string;
  labels: LabelDto[];
}

const NO_LEFT = new Set<string>();

/** Focus in an element or in one of its selection windows (`data-table-editor`, located outside the portal) */
function useEditingWithin(ref: { current: HTMLElement | null }): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const a = document.activeElement;
        setOn(!!a && a !== document.body && (!!ref.current?.contains(a) || !!a.closest('[data-table-editor]')));
      }, 0);
    };
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', check);
    };
  }, [ref]);
  return on;
}

/** Cell with the same selection window as in List and Board; after the selection, the focus is back on the cell */
function CellPicker({ task, kind, label, ctx, children }: { task: TaskDto; kind: PickerKind; label: string; ctx: RowCtx; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setTimeout(() => ref.current?.focus(), 0);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      label={t(`picker.${kind}` as MessageKey)}
      anchor={
        <button ref={ref} type="button" aria-haspopup="dialog" aria-label={label} onClick={() => setOpen(true)} className="flex min-h-9 min-w-12 items-center rounded-md px-1 text-left hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] dark:hover:bg-zinc-800">
          {children}
        </button>
      }
    >
      {open && (
        <div data-table-editor="">
          <Suspense fallback={null}>
            <PickerPanel kind={kind} task={task} members={ctx.members} labels={ctx.labels} onDone={close} />
          </Suspense>
        </div>
      )}
    </Popover>
  );
}

/** A row – memo; status of the table comes via ONE stable Ref object (measurement report P5) */
const TableRow = memo(function TableRow({
  task,
  columns,
  colKeys,
  widths,
  pinTitle,
  ctx,
  selectable,
  labelsKnown,
  left,
  saved,
}: {
  task: TaskDto;
  columns: Column[];
  /** W05: Sequence of visible columns (`|`-separated) and widths (JSON) – strings keep memo stable */
  colKeys: string;
  widths: string;
  pinTitle: boolean;
  ctx: { current: RowCtx };
  selectable: boolean;
  labelsKnown: boolean;
  /** For redrawing only for changed fields */
  fieldsKey: string;
  /** no longer fits the filter – stops until the edit ends */
  left: boolean;
  /** just confirmed stored fields ()`dueDate,…@Zeit` */
  saved: string | null;
}) {
  const c = ctx.current;
  const keys = colKeys ? colKeys.split('|') : [];
  const w = JSON.parse(widths) as Record<string, number>;
  const wOf = (k: string) => (w[k] ? { width: w[k], minWidth: w[k], maxWidth: w[k], overflow: 'hidden' } : undefined);
  const fieldById = new Map(c.fields.map((f) => [f.id, f]));
  const savedFields = saved ? saved.split('@')[0]!.split(',') : [];
  const FIELD_OF: Partial<Record<Column, string>> = { status: 'statusId', assignees: 'assigneeIds', due: 'dueDate', priority: 'priority', labels: 'labelIds' };
  const selected = useSelected(task.id);
  const done = !!task.completedAt;
  const cell = (col: Column) => {
    switch (col) {
      case 'status':
        return c.edit ? (
          <Select
            aria-label={t('table.statusOf', { title: task.title })}
            value={task.statusId}
            onChange={(e) => {
              const s = c.byStatus.get(e.target.value);
              void changeTask(task, { statusId: e.target.value }, { statusId: e.target.value, completedAt: s ? completionAfterStatus(task, s) : task.completedAt }, s?.name).catch(() => {});
            }}
            className="min-h-9 py-1"
          >
            {c.statuses.filter(s => (s.listId ?? null) === (c.byList.get(task.listId)?.ownWorkflow ? task.listId : null)).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        ) : (
          c.byStatus.get(task.statusId)?.name
        );
      case 'list':
        return c.byList.get(task.listId) ? (
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">{listName(c.byList.get(task.listId)!)}</span>
            {/* ADR 0232 */}
            <AreaOriginChip areaId={c.byList.get(task.listId)!.areaId} />
          </span>
        ) : '';
      case 'assignees': {
        const names = task.assigneeIds.map((id) => c.byMember.get(id) ?? '?');
        const avatars = (
          <span className="flex -space-x-1" aria-label={names.join(', ')}>
            {task.assigneeIds.map((id) => (
              <Avatar key={id} name={c.byMember.get(id) ?? '?'} image={c.members.find(m => m.userId === id)?.image} />
            ))}
            {!names.length && c.edit && <span className="text-zinc-400" aria-hidden>–</span>}
            <ContactChips projectId={task.projectId} taskId={task.id} />
          </span>
        );
        return c.edit ? (
          <CellPicker task={task} kind="people" ctx={c} label={t('table.assigneesOf', { title: task.title, names: names.join(', ') || t('table.nobody') })}>
            {avatars}
          </CellPicker>
        ) : (
          avatars
        );
      }
      case 'due':
        return c.edit ? (
          <CellPicker task={task} kind="due" ctx={c} label={t('table.dueOf', { title: task.title }) + (task.dueDate ? `: ${formatDueAt(task.dueDate, task.dueTime)}` : '')}>
            {task.dueDate ? formatDueAt(task.dueDate, task.dueTime) : <span className="text-zinc-400" aria-hidden>–</span>}
          </CellPicker>
        ) : task.dueDate ? (
          formatDueAt(task.dueDate, task.dueTime)
        ) : (
          ''
        );
      case 'start':
        return task.startDate ? formatDue(task.startDate) : '';
      case 'priority':
        return c.edit ? (
          <CellPicker task={task} kind="priority" ctx={c} label={t('table.priorityOf', { title: task.title }) + (task.priority ? `: ${priorityName(task.priority)}` : '')}>
            {task.priority ? priorityName(task.priority) : <span className="text-zinc-400" aria-hidden>–</span>}
          </CellPicker>
        ) : task.priority ? (
          priorityName(task.priority)
        ) : (
          ''
        );
      case 'labels': {
        if (!labelsKnown) return null;
        const chips = (
          <span className="flex flex-wrap gap-1">
            {task.labelIds.map((id) => {
              const l = c.byLabel.get(id);
              return l ? <LabelChip key={id} label={l} /> : null;
            })}
            {!task.labelIds.length && c.edit && <span className="text-zinc-400" aria-hidden>–</span>}
          </span>
        );
        return c.edit ? (
          <CellPicker task={task} kind="labels" ctx={c} label={t('table.labelsOf', { title: task.title })}>
            {chips}
          </CellPicker>
        ) : (
          chips
        );
      }
      case 'progress': {
        const n = task.subtaskCount + task.checklistCount;
        return n ? `${task.subtaskDone + task.checklistDone}/${n}` : '';
      }
      case 'created':
        return formatWhen(task.createdAt);
      case 'updated':
        return formatWhen(task.updatedAt);
      case 'key':
        return null;
    }
  };
  return (
    <tr
      data-task-number={task.number}
      aria-selected={selected || undefined}
      data-left-filter={left || undefined}
      // AF18: active line (focus on it) clearly, but different from selection and error
      className={`border-t border-zinc-100 focus-within:bg-zinc-50 dark:border-zinc-800 dark:focus-within:bg-zinc-900/60 ${selected ? 'bg-[var(--color-accent)]/10' : ''} ${left ? 'opacity-60' : ''}`}
    >
      {selectable && (
        <td className="bg-zinc-50/80 px-2 dark:bg-zinc-900/40">
          <input type="checkbox" checked={selected} onChange={() => selection.toggle(task.id)} aria-label={t('table.selectRow', { title: task.title })} className="size-4" />
        </td>
      )}
      <td className="px-1 py-0.5" data-done-cell="">
        <DoneToggle task={task} />
      </td>
      {columns.includes('key') && <td className="px-2 py-1 font-mono text-xs whitespace-nowrap text-zinc-500">{task.number ? taskKey(c.projectKey, task.number) : ''}</td>}
      <td className={`relative px-2 py-1 ${pinTitle ? PIN_CLS + ' bg-white dark:bg-zinc-950' : ''}`} style={wOf('title')}>
        {/* W03: same identity as in list and board – accent stripe, small cover picture */}
        <AccentBar accent={task.accent} className="inset-y-1.5 left-0 w-[3px] rounded-full" />
        {task.cover && <TaskCover task={task} decorative className="mr-2 inline-block size-6 rounded align-middle" />}
        <button type="button" onClick={() => c.onOpen(task.id)} data-task-title="" className={`min-h-9 max-w-full truncate text-left hover:underline sm:max-w-md ${done ? 'text-zinc-500 line-through dark:text-zinc-400' : ''}`}>
          <MilestoneMark on={task.milestone} />
          {task.title}
        </button>
        {left && <span className="ml-2 text-xs text-zinc-500">{t('table.leavesFilter')}</span>}
      </td>
      {keys.map((k) => {
        if (k.startsWith('f:')) {
          const f = fieldById.get(k.slice(2));
          if (!f) return null;
          if (f.listIds && !f.listIds.includes(task.listId) && task.fields[f.id] === undefined) return <td key={k} style={wOf(k)} />;
          return (
        <td key={k} style={wOf(k)} className={`max-w-64 truncate px-2 py-1 whitespace-nowrap text-zinc-700 dark:text-zinc-300 ${f.kind === 'number' ? 'text-right' : ''}`}>
          {/* Selection and Yes/No directly in the cell; everything else in the details */}
          {c.edit && f.kind === 'checkbox' ? (
            <input type="checkbox" checked={task.fields[f.id] === true} onChange={(e) => void setFieldValues(task, { [f.id]: e.target.checked })} aria-label={`${f.name}: ${task.title}`} className="size-4" />
          ) : c.edit && f.kind === 'select' ? (
            <Select aria-label={`${f.name}: ${task.title}`} value={typeof task.fields[f.id] === 'string' ? (task.fields[f.id] as string) : ''} onChange={(e) => void setFieldValues(task, { [f.id]: e.target.value || null })} className="min-h-9 py-1">
              <option value="">{t('fields.empty')}</option>
              {f.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          ) : (
            <FieldValueView field={f} value={task.fields[f.id]} members={c.members} projectId={task.projectId} />
          )}
        </td>
      
          );
        }
        const col = k as Column;
        const isSaved = !!FIELD_OF[col] && savedFields.includes(FIELD_OF[col]!);
        return (
          <td key={col} style={wOf(col)} data-saved={isSaved || undefined} className={`relative px-2 py-1 whitespace-nowrap text-zinc-700 [&:has(:focus-visible)]:outline-2 [&:has(:focus-visible)]:-outline-offset-2 [&:has(:focus-visible)]:outline-[var(--color-accent)] dark:text-zinc-300 ${isSaved ? 'cell-saved' : ''}`}>
            {cell(col)}
            {/* stored – even without color and movement recognizable */}
            {isSaved && (
              <span className="absolute top-0.5 right-0.5 text-emerald-600" title={t('common.saved')}>
                <Check className="size-3" aria-hidden />
                <span className="sr-only">{t('common.saved')}</span>
              </span>
            )}
          </td>
        );
      
      })}
    </tr>
  );
});
