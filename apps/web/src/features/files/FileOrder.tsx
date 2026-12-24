import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowDownUp, Check, Filter, Search, X } from 'lucide-react';
import { FILE_TYPE_GROUP_KEYS, fileTypeGroup, type FileDateBy, type FileDto, type FileQueryResultDto, type FileSort, type FileTypeGroup, type ProjectMemberDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { FILTER_KEYS, rememberedSort, rememberSort } from './filePreferences.js';
export { FILTER_KEYS } from './filePreferences.js';
import { useFileTags } from '../../platform/queries.js';
import { TagChip } from './FileTags.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';

/**
 * 0.149 (ADR 0151): Ablage sortieren, suchen und eingrenzen. Suche und Filter stehen in der Adresse (Vorschau und
 * Zurück behalten sie), Sortierung und letzte Ansicht werden je Konto/Projekt im Browser gemerkt. Ohne Suche und Filter bleibt die Ordneransicht die
 * bisherige Liste (mit Hochladen, Ziehen, Offline-Overlays) – nur ihre Reihenfolge folgt der gewählten Sortierung.
 */
export type FileApproval = 'pending' | 'approved' | 'changes' | 'none';
export interface FileFilters {
  suche?: string;
  umfang?: 'projekt';
  typ?: string;
  datum?: FileDateBy;
  von?: string;
  bis?: string;
  person?: string;
  offen?: '1';
  abnahme?: FileApproval;
  neu?: '1';
  /** 0.152: Tag-IDs (kommagetrennt), „alle“ = jede Datei trägt alle gewählten */
  tag?: string;
  tagmodus?: 'alle';
  /** 0.152: Darstellung Liste (Standard) oder Raster – keine Eingrenzung */
  layout?: 'raster';
}
export type SortState = { key: FileSort; dir: 'asc' | 'desc' };

/** Naheliegende Richtung je Sortierung: Namen und Typen aufsteigend, Daten und Größe absteigend */
const NATURAL_DIR: Record<FileSort, 'asc' | 'desc'> = {
  name: 'asc',
  type: 'asc',
  updated: 'desc',
  created: 'desc',
  version: 'desc',
  size: 'desc',
};
export const SORTS: FileSort[] = ['name', 'updated', 'created', 'version', 'type', 'size'];

export function useFileSort(projectId: string, viewer: string): [SortState, (s: SortState) => void] {
  const [sort, setSort] = useState<SortState>(() => rememberedSort(projectId, viewer));
  return [
    sort,
    (next) => {
      setSort(next);
      rememberSort(projectId, viewer, next);
    },
  ];
}

export const types = (f: FileFilters): FileTypeGroup[] => (f.typ ?? '').split(',').filter((x): x is FileTypeGroup => (FILE_TYPE_GROUP_KEYS as readonly string[]).includes(x));
/** Grenzt etwas ein (außer dem Geltungsbereich)? Dann zeigt die Ablage Treffer statt des Ordnerinhalts */
export const tagIds = (f: FileFilters) => (f.tag ?? '').split(',').filter((x) => /^[0-9a-f-]{36}$/.test(x));
export const narrowing = (f: FileFilters) => !!(f.suche?.trim() || types(f).length || f.von || f.bis || f.person || f.offen || f.abnahme || f.neu || tagIds(f).length);
export const searching = (f: FileFilters) => narrowing(f) || f.umfang === 'projekt';

export function queryString(f: FileFilters, sort: SortState, folderId: string | null): string {
  const p = new URLSearchParams();
  p.set('scope', f.umfang === 'projekt' ? 'project' : 'folder');
  if (f.umfang !== 'projekt' && folderId) p.set('folder', folderId);
  p.set('sort', sort.key);
  p.set('dir', sort.dir);
  if (f.suche?.trim()) p.set('q', f.suche.trim());
  const ty = types(f);
  if (ty.length) p.set('type', ty.join(','));
  if (f.von || f.bis) {
    p.set('dateBy', f.datum ?? 'updated');
    if (f.von) p.set('from', f.von);
    if (f.bis) p.set('to', f.bis);
    p.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone);
  }
  if (f.person) p.set('uploader', f.person);
  if (f.offen) p.set('open', '1');
  if (f.abnahme) p.set('approval', f.abnahme);
  if (f.neu) p.set('new', '1');
  if (tagIds(f).length) {
    p.set('tag', tagIds(f).join(','));
    if (f.tagmodus === 'alle') p.set('tagMode', 'all');
  }
  return p.toString();
}

const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
const dateOf = (f: FileDto, key: FileSort) => (key === 'created' ? f.createdAt : key === 'version' ? (f.versionAt ?? f.createdAt) : f.updatedAt);

/** Ordneransicht ohne Filter: gleiche Bedeutung wie der Server – Gleichstand über Name (natürlich), dann ID */
export function sortFiles(files: FileDto[], sort: SortState): FileDto[] {
  if (sort.key === 'name' && sort.dir === 'asc') return files;
  const sign = sort.dir === 'desc' ? -1 : 1;
  const tie = (a: FileDto, b: FileDto) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const primary = (a: FileDto, b: FileDto): number => {
    switch (sort.key) {
      case 'name':
        return collator.compare(a.name, b.name);
      case 'size':
        return a.size - b.size;
      case 'type':
        return FILE_TYPE_GROUP_KEYS.indexOf(fileTypeGroup(a.mime, a.name)) - FILE_TYPE_GROUP_KEYS.indexOf(fileTypeGroup(b.mime, b.name)) || collator.compare(ext(a.name), ext(b.name));
      default:
        return dateOf(a, sort.key).localeCompare(dateOf(b, sort.key));
    }
  };
  return [...files].sort((a, b) => sign * primary(a, b) || tie(a, b));
}
const ext = (n: string) => /\.([^.]+)$/.exec(n)?.[1]?.toLowerCase() ?? '';

/** Welches Datum die Zeile zeigt – passend zur Sortierung bzw. zum gewählten Datumsbezug */
export function shownDate(f: FileDto, sort: SortState, filters: FileFilters): { at: string; label: string } {
  const by: FileSort = sort.key === 'created' || sort.key === 'version' || sort.key === 'updated' ? sort.key : (filters.von || filters.bis) && filters.datum ? filters.datum : 'updated';
  return { at: dateOf(f, by), label: t(`fileOrder.dateLabel.${by}` as 'fileOrder.dateLabel.updated') };
}

/**
 * „Keine wandernden Zeilen unter dem Zeiger“: Solange in der Liste bedient wird (Fokus innerhalb, offenes Menü),
 * bleibt die angezeigte Reihenfolge stehen; neue Einträge kommen ans Ende, die neue Ordnung gilt beim Verlassen.
 */
export function useStableOrder<T extends { id: string }>(items: T[], box: React.RefObject<HTMLElement | null>): T[] {
  const [held, setHeld] = useState(false);
  const order = useRef<string[]>([]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const busy = () => !!(el.contains(document.activeElement) || el.querySelector('[data-state="open"]'));
    const on = () => setHeld(busy());
    const off = () => setTimeout(() => setHeld(busy()), 0);
    el.addEventListener('focusin', on);
    el.addEventListener('focusout', off);
    return () => {
      el.removeEventListener('focusin', on);
      el.removeEventListener('focusout', off);
    };
  }, [box]);
  return useMemo(() => {
    if (!held) {
      order.current = items.map((i) => i.id);
      return items;
    }
    const byId = new Map(items.map((i) => [i.id, i]));
    const kept = order.current.map((id) => byId.get(id)).filter((x): x is T => !!x);
    const known = new Set(order.current);
    const added = items.filter((i) => !known.has(i.id));
    const next = [...kept, ...added];
    order.current = next.map((i) => i.id);
    return next;
  }, [items, held]);
}

/* ---------- Kopf: Suche, Geltungsbereich, Sortieren, Filter ---------- */

export function FileToolbar({
  filters,
  set,
  sort,
  setSort,
  folderName,
  result,
  members,
  onFilterOpen,
  projectId,
  extra,
}: {
  projectId: string;
  /** 0.152: Darstellung und Ansichten rechts neben Filter */
  extra?: ReactNode;
  filters: FileFilters;
  set: (patch: Partial<FileFilters>) => void;
  onFilterOpen?: () => void;
  sort: SortState;
  setSort: (s: SortState) => void;
  folderName: string;
  result: FileQueryResultDto | undefined;
  members: ProjectMemberDto[];
}) {
  const [text, setText] = useState(filters.suche ?? '');
  const [filterOpen, setFilterOpen] = useState(false);
  // Tippen sammeln, damit nicht jeder Buchstabe eine Anfrage und einen Adresseintrag erzeugt
  useEffect(() => setText(filters.suche ?? ''), [filters.suche]);
  useEffect(() => {
    if ((filters.suche ?? '') === text) return;
    const h = setTimeout(() => set({ suche: text || undefined }), 250);
    return () => clearTimeout(h);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = activeCount(filters);
  return (
    <div className="flex w-full flex-wrap items-center gap-2" data-files-order="">
      <div className="flex min-w-0 flex-1 basis-56 items-center gap-1 rounded-lg border border-zinc-300 bg-white pl-3 focus-within:ring-2 focus-within:ring-[var(--color-accent)] dark:border-zinc-700 dark:bg-zinc-900">
        <Search className="size-4 shrink-0 text-zinc-400" aria-hidden />
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') set({ suche: text || undefined });
            if (e.key === 'Escape' && text) (e.preventDefault(), setText(''), set({ suche: undefined }));
          }}
          placeholder={t('fileOrder.searchPlaceholder')}
          aria-label={t('fileOrder.search')}
          className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
          data-files-search=""
        />
        {/* Geltungsbereich sichtbar und umschaltbar */}
        <select
          value={filters.umfang ?? ''}
          onChange={(e) => set({ umfang: e.target.value === 'projekt' ? 'projekt' : undefined })}
          aria-label={t('fileOrder.scope')}
          className="min-h-11 max-w-40 shrink-0 truncate rounded-r-lg border-l border-zinc-200 bg-transparent px-2 text-xs text-zinc-700 outline-none dark:border-zinc-700 dark:text-zinc-300"
          data-files-scope={filters.umfang ?? 'ordner'}
        >
          <option value="">{t('fileOrder.scopeFolder', { name: folderName })}</option>
          <option value="projekt">{t('fileOrder.scopeProject')}</option>
        </select>
      </div>
      <SortMenu sort={sort} setSort={setSort} />
      <button
        type="button"
        onClick={() => {
          onFilterOpen?.();
          setFilterOpen(true);
        }}
        className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border px-3 text-sm ${active ? 'border-[var(--color-accent)] text-[var(--color-accent-text)]' : 'border-zinc-300 text-zinc-800 dark:border-zinc-700 dark:text-zinc-200'} hover:bg-zinc-100 dark:hover:bg-zinc-800`}
        aria-label={active ? t('fileOrder.filterActive', { n: active }) : t('fileOrder.filter')}
        data-files-filter-button={active}
      >
        <Filter className="size-4" aria-hidden />
        <span className="max-sm:sr-only">{t('fileOrder.filter')}</span>
        {active > 0 && (
          <span aria-hidden className="rounded-full bg-[var(--color-accent)] px-2 text-xs font-medium text-on-accent">
            {active}
          </span>
        )}
      </button>
      {extra}
      {filterOpen && <FilterSheet projectId={projectId} filters={filters} set={set} result={result} members={members} onClose={() => setFilterOpen(false)} />}
    </div>
  );
}

const activeCount = (f: FileFilters) => types(f).length + tagIds(f).length + (f.von || f.bis ? 1 : 0) + (f.person ? 1 : 0) + (f.offen ? 1 : 0) + (f.abnahme ? 1 : 0) + (f.neu ? 1 : 0);

function SortMenu({ sort, setSort }: { sort: SortState; setSort: (s: SortState) => void }) {
  const item = 'flex min-h-11 cursor-pointer items-start gap-2 rounded-lg px-3 py-2 outline-none data-[highlighted]:bg-zinc-100 dark:data-[highlighted]:bg-zinc-800';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm text-zinc-800 hover:bg-zinc-100 data-[state=open]:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 dark:data-[state=open]:bg-zinc-800"
        aria-label={t('fileOrder.sortBy', {
          key: t(`fileOrder.sort.${sort.key}` as 'fileOrder.sort.name'),
          dir: t(`fileOrder.dir.${sort.dir}` as 'fileOrder.dir.asc'),
        })}
        data-files-sort={`${sort.key}:${sort.dir}`}
      >
        <ArrowDownUp className="size-4" aria-hidden />
        <span className="max-sm:sr-only">{t(`fileOrder.sort.${sort.key}` as 'fileOrder.sort.name')}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 w-72 max-w-[calc(100vw-1rem)] rounded-xl border border-zinc-200 bg-white p-1 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900"
        >
          <DropdownMenu.Label className="px-3 py-1 text-xs font-medium text-zinc-500">{t('fileOrder.sortLabel')}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={sort.key} onValueChange={(k) => setSort({ key: k as FileSort, dir: NATURAL_DIR[k as FileSort] })}>
            {SORTS.map((k) => (
              <DropdownMenu.RadioItem key={k} value={k} className={item} data-sort-option={k}>
                <span className="mt-0.5 size-4 shrink-0">
                  <DropdownMenu.ItemIndicator>
                    <Check className="size-4" aria-hidden />
                  </DropdownMenu.ItemIndicator>
                </span>
                <span>
                  {t(`fileOrder.sort.${k}` as 'fileOrder.sort.name')}
                  {/* Bedeutung knapp erläutern, wo sie nicht selbstverständlich ist */}
                  {(k === 'updated' || k === 'version' || k === 'name') && <span className="block text-xs text-zinc-500">{t(`fileOrder.sortHint.${k}` as 'fileOrder.sortHint.updated')}</span>}
                </span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />
          <DropdownMenu.RadioGroup value={sort.dir} onValueChange={(d) => setSort({ key: sort.key, dir: d as 'asc' | 'desc' })}>
            {(['asc', 'desc'] as const).map((d) => (
              <DropdownMenu.RadioItem key={d} value={d} className={item} data-sort-dir={d}>
                <span className="mt-0.5 size-4 shrink-0">
                  <DropdownMenu.ItemIndicator>
                    <Check className="size-4" aria-hidden />
                  </DropdownMenu.ItemIndicator>
                </span>
                {t(`fileOrder.dirFor.${sort.key === 'name' || sort.key === 'type' ? 'text' : sort.key === 'size' ? 'size' : 'date'}.${d}` as 'fileOrder.dirFor.text.asc')}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const APPROVALS: FileApproval[] = ['pending', 'approved', 'changes', 'none'];

function isoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function FilterSheet({
  projectId,
  filters,
  set,
  result,
  members,
  onClose,
}: {
  projectId: string;
  filters: FileFilters;
  set: (patch: Partial<FileFilters>) => void;
  result: FileQueryResultDto | undefined;
  members: ProjectMemberDto[];
  onClose: () => void;
}) {
  const chosen = types(filters);
  const name = (id: string) => members.find((m) => m.userId === id)?.name ?? t('fileOrder.formerMember');
  const preset = (days: number) => {
    const from = new Date();
    from.setDate(from.getDate() - (days - 1));
    set({ von: isoDay(from), bis: undefined });
  };
  const uploaders = result?.uploaders ?? [];
  return (
    <Sheet open onClose={onClose} title={t('fileOrder.filterTitle')}>
      <div className="space-y-6" data-files-filter-sheet="">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('fileOrder.type')}</legend>
          <div className="flex flex-wrap gap-2">
            {FILE_TYPE_GROUP_KEYS.map((g) => {
              const on = chosen.includes(g);
              const n = result?.typeCounts[g] ?? 0;
              return (
                <button
                  key={g}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ typ: (on ? chosen.filter((x) => x !== g) : [...chosen, g]).join(',') || undefined })}
                  className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm ${on ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent-text)]' : 'border-zinc-300 dark:border-zinc-700'} ${!on && result && !n ? 'opacity-60' : ''}`}
                  data-filter-type={g}
                >
                  {t(`fileOrder.types.${g}` as 'fileOrder.types.image')}
                  {result && <span className="text-xs tabular-nums text-zinc-500">{n}</span>}
                </button>
              );
            })}
          </div>
        </fieldset>
        <TagFilter projectId={projectId} filters={filters} set={set} counts={result?.tagCounts} />
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('fileOrder.period')}</legend>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">{t('fileOrder.dateBy')}</span>
            <Select
              value={filters.datum ?? 'updated'}
              onChange={(e) => set({ datum: e.target.value === 'updated' ? undefined : (e.target.value as FileDateBy) })}
              className="w-full"
              data-filter-date-by=""
            >
              <option value="updated">{t('fileOrder.sort.updated')}</option>
              <option value="created">{t('fileOrder.sort.created')}</option>
              <option value="version">{t('fileOrder.sort.version')}</option>
            </Select>
          </label>
          <div className="flex flex-wrap gap-2">
            {[7, 30].map((d) => (
              <Button key={d} variant="ghost" onClick={() => preset(d)} data-filter-preset={d}>
                {t('fileOrder.lastDays', { n: d })}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">{t('fileOrder.from')}</span>
              <Input type="date" value={filters.von ?? ''} max={filters.bis} onChange={(e) => set({ von: e.target.value || undefined })} data-filter-from="" />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">{t('fileOrder.to')}</span>
              <Input type="date" value={filters.bis ?? ''} min={filters.von} onChange={(e) => set({ bis: e.target.value || undefined })} data-filter-to="" />
            </label>
          </div>
        </fieldset>
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('fileOrder.uploader')}</span>
          <Select value={filters.person ?? ''} onChange={(e) => set({ person: e.target.value || undefined })} className="w-full" data-filter-uploader="">
            <option value="">{t('fileOrder.anyone')}</option>
            {filters.person && !uploaders.some((u) => u.id === filters.person) && <option value={filters.person}>{name(filters.person)}</option>}
            {uploaders.map((u) => (
              <option key={u.id} value={u.id}>
                {name(u.id)} ({u.n})
              </option>
            ))}
          </Select>
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('fileOrder.approval')}</span>
          <Select value={filters.abnahme ?? ''} onChange={(e) => set({ abnahme: (e.target.value || undefined) as FileApproval | undefined })} className="w-full" data-filter-approval="">
            <option value="">{t('fileOrder.any')}</option>
            {APPROVALS.map((a) => (
              <option key={a} value={a}>
                {t(`fileOrder.approvals.${a}` as 'fileOrder.approvals.pending')}
              </option>
            ))}
          </Select>
        </label>
        <div className="space-y-1">
          <Toggle on={!!filters.offen} onChange={(v) => set({ offen: v ? '1' : undefined })} data="open">
            {t('fileOrder.openComments')}
          </Toggle>
          <Toggle on={!!filters.neu} onChange={(v) => set({ neu: v ? '1' : undefined })} data="new">
            {t('fileOrder.newForMe')}
          </Toggle>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <span className="text-sm text-zinc-600 dark:text-zinc-400" role="status">
            {result ? t('fileOrder.hits', { n: result.total }) : ''}
          </span>
          <span className="flex gap-2">
            {activeCount(filters) > 0 && (
              <Button variant="ghost" onClick={() => set(resetPatch(filters, false))}>
                {t('fileOrder.reset')}
              </Button>
            )}
            <Button variant="primary" onClick={onClose} data-filter-done="">
              {t('fileOrder.done')}
            </Button>
          </span>
        </div>
      </div>
    </Sheet>
  );
}

function Toggle({ on, onChange, children, data }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode; data: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-1">
      <input type="checkbox" data-pop="" checked={on} onChange={(e) => onChange(e.target.checked)} className="size-5 accent-[var(--color-accent)]" data-filter-toggle={data} />
      <span className="text-sm">{children}</span>
    </label>
  );
}

/** Alles Eingrenzende zurücksetzen; mit `all` auch Suche und Geltungsbereich */
export function resetPatch(f: FileFilters, all: boolean): Partial<FileFilters> {
  const patch: Partial<FileFilters> = {};
  for (const k of FILTER_KEYS) if (f[k] !== undefined && k !== 'layout' && (all || (k !== 'suche' && k !== 'umfang'))) patch[k] = undefined;
  return patch;
}

/* ---------- Chips unter dem Kopf ---------- */

export function FilterChips({
  filters,
  set,
  result,
  members,
  projectId,
}: {
  filters: FileFilters;
  set: (patch: Partial<FileFilters>) => void;
  result: FileQueryResultDto | undefined;
  members: ProjectMemberDto[];
  projectId: string;
}) {
  const allTags = useFileTags(projectId, tagIds(filters).length > 0).data;
  const chips: { key: string; label: string; n?: number; remove: Partial<FileFilters> }[] = [];
  const chosen = types(filters);
  for (const g of chosen)
    chips.push({
      key: `typ-${g}`,
      label: t(`fileOrder.types.${g}` as 'fileOrder.types.image'),
      n: result?.typeCounts[g],
      remove: { typ: chosen.filter((x) => x !== g).join(',') || undefined },
    });
  if (filters.von || filters.bis) {
    const by = t(`fileOrder.sort.${filters.datum ?? 'updated'}` as 'fileOrder.sort.updated');
    const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
    chips.push({
      key: 'zeit',
      label: `${by}: ${filters.von ? fmt(filters.von) : '…'} – ${filters.bis ? fmt(filters.bis) : t('fileOrder.today')}`,
      remove: { von: undefined, bis: undefined, datum: undefined },
    });
  }
  if (filters.person)
    chips.push({
      key: 'person',
      label: t('fileOrder.uploadedBy', {
        name: members.find((m) => m.userId === filters.person)?.name ?? t('fileOrder.formerMember'),
      }),
      n: result?.uploaders.find((u) => u.id === filters.person)?.n ?? (result ? 0 : undefined),
      remove: { person: undefined },
    });
  for (const id of tagIds(filters)) {
    const tag = allTags?.find((x) => x.id === id);
    chips.push({ key: `tag-${id}`, label: `${t('tags.chip')}: ${tag?.name ?? '…'}`, n: result?.tagCounts?.[id] ?? (result ? 0 : undefined), remove: { tag: tagIds(filters).filter((x) => x !== id).join(',') || undefined, ...(tagIds(filters).length <= 2 ? { tagmodus: undefined } : {}) } });
  }
  if (tagIds(filters).length > 1) chips.push({ key: 'tagmodus', label: filters.tagmodus === 'alle' ? t('tags.modeAll') : t('tags.modeAny'), remove: filters.tagmodus === 'alle' ? { tagmodus: undefined } : { tagmodus: 'alle' } });
  if (filters.offen) chips.push({ key: 'offen', label: t('fileOrder.openComments'), remove: { offen: undefined } });
  if (filters.abnahme)
    chips.push({
      key: 'abnahme',
      label: t(`fileOrder.approvals.${filters.abnahme}` as 'fileOrder.approvals.pending'),
      remove: { abnahme: undefined },
    });
  if (filters.neu) chips.push({ key: 'neu', label: t('fileOrder.newForMe'), remove: { neu: undefined } });
  if (!chips.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('fileOrder.activeFilters')} data-files-chips="">
      {chips.map((c) => (
        <span key={c.key} className="row-in inline-flex min-h-9 items-center gap-1 rounded-full bg-[var(--color-accent)]/10 pl-3 text-sm text-[var(--color-accent-text)]" data-chip={c.key}>
          {c.label}
          {c.n !== undefined && <span className="tabular-nums opacity-75">· {c.n}</span>}
          <button
            type="button"
            onClick={() => set(c.remove)}
            aria-label={t('fileOrder.removeFilter', { name: c.label })}
            className="grid size-9 place-items-center rounded-full hover:bg-[var(--color-accent)]/15 pointer-coarse:size-11"
          >
            <X className="size-4" aria-hidden />
          </button>
        </span>
      ))}
      <Button variant="ghost" onClick={() => set(resetPatch(filters, false))} data-files-reset="">
        {t('fileOrder.reset')}
      </Button>
    </div>
  );
}

/** 0.152: Tags im Filterdialog – Trefferzahl je Begriff; „einer der gewählten“ (Standard) oder „alle“ */
function TagFilter({ projectId, filters, set, counts }: { projectId: string; filters: FileFilters; set: (patch: Partial<FileFilters>) => void; counts?: Record<string, number> }) {
  const tags = useFileTags(projectId).data ?? [];
  const chosen = tagIds(filters);
  if (!tags.length) return null;
  return (
    <fieldset className="space-y-2" data-filter-tags="">
      <legend className="text-sm font-medium">{t('tags.title')}</legend>
      <div className="flex flex-wrap gap-2">
        {tags.map((x) => {
          const on = chosen.includes(x.id);
          return (
            <button
              key={x.id}
              type="button"
              aria-pressed={on}
              onClick={() => set({ tag: (on ? chosen.filter((y) => y !== x.id) : [...chosen, x.id]).join(',') || undefined })}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-2 text-sm ${on ? 'border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]' : 'border-zinc-300 dark:border-zinc-700'}`}
              data-filter-tag={x.name}
            >
              <TagChip tag={x} />
              {counts && <span className="pr-1 text-xs tabular-nums text-zinc-500">{counts[x.id] ?? 0}</span>}
            </button>
          );
        })}
      </div>
      {chosen.length > 1 && (
        <div className="inline-flex gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800" role="radiogroup" aria-label={t('tags.mode')}>
          {(['any', 'all'] as const).map((m) => {
            const on = (filters.tagmodus === 'alle') === (m === 'all');
            return (
              <button key={m} type="button" role="radio" aria-checked={on} onClick={() => set({ tagmodus: m === 'all' ? 'alle' : undefined })} className={`min-h-11 rounded-md px-3 text-sm ${on ? 'bg-white font-medium shadow-sm dark:bg-zinc-950' : ''}`} data-tag-mode={m}>
                {m === 'all' ? t('tags.modeAll') : t('tags.modeAny')}
              </button>
            );
          })}
        </div>
      )}
      <p className="text-xs text-zinc-500">{t('tags.andHint')}</p>
    </fieldset>
  );
}
