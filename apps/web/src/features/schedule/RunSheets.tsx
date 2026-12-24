import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronLeft, Clock, Columns3, Copy, FileDown, FileSpreadsheet, FileUp, Heading, ListPlus, MoreHorizontal, Pause, Play, Plus, Radio, RotateCcw, Share2, SkipBack, SkipForward, Trash2, X } from 'lucide-react';
import type { ProjectDto, ProjectEventDto, RunSheetColumn, RunSheetDto, RunSheetImportDto, RunSheetRow } from '@werft/contracts';
import { fromMinutes, todayIn, toMinutes } from '@werft/domain';
import { formatDate, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { Menu, MenuItem } from '../../ui/Menu.js';
import { mayShare, ShareDialog } from '../share/ShareDialog.js';
import { usePartyHints } from '../providers/ProviderPicker.js';
import { clockOf, GuestNumbers, LiveBanner, RunTable, useNow, usePlan } from './runSheetView.js';

/**
 * ADR 0342: Ablaufpläne (Minutenregie) im Termine-Werkzeug. Zeilen mit Dauer (oder fester Uhrzeit), Gewerk bzw.
 * Dienstleister, Ort und Ansage; Abschnitte gliedern. Der Entwurf wird lokal mitgeschrieben und automatisch gespeichert.
 * Am Tag selbst läuft der Plan live (Weiter/Zurück) – Verzug und nächste Ansage für alle sichtbar, auch per Link.
 */
type View = { kind: 'list' } | { kind: 'edit'; id: string } | { kind: 'live'; id: string };
const key = (pid: string) => ['p', pid, 'runsheets'] as const;
type Draft = Pick<RunSheetDto, 'title' | 'day' | 'start' | 'notes' | 'rows' | 'columns' | 'eventId'>;
const draftKey = (id: string) => `runsheet:${id}`;
const localId = () => Math.random().toString(36).slice(2, 10);
const blank = (kind: RunSheetRow['kind'] = 'item'): RunSheetRow => ({ id: localId(), kind, title: '', minutes: kind === 'item' ? 15 : 0, fixed: null, who: '', place: '', cue: '', extra: {} });

/** ADR 0346: Tabelle (Excel/CSV) in einen Ablaufplan übernehmen – anhängen oder ersetzen */
export async function importFile(sheetId: string, file: File, mode: 'append' | 'replace') {
  const r = await fetch(`/api/runsheets/${sheetId}/import?opId=${newOpId()}&mode=${mode}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(file.name) }, body: file });
  const data = (await r.json()) as RunSheetImportDto & { message?: string };
  if (!r.ok) throw new Error(data.message ?? t('error.generic'));
  return data;
}

/** Programmpunkte der Termine an einem Tag als Zeilen: je Termin ein Abschnitt, Punkte mit fester Uhrzeit */
export function rowsFromEvents(events: readonly ProjectEventDto[], day: string): RunSheetRow[] {
  const out: RunSheetRow[] = [];
  const onDay = events.filter((e) => e.startDay === day && e.state !== 'cancelled').sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? ''));
  for (const e of onDay) {
    const end = e.endTime && e.endDay === day ? toMinutes(e.endTime) : null;
    const timed = e.agenda.filter((a) => a.title.trim());
    if (!timed.length) {
      const minutes = e.startTime && end !== null ? Math.max(5, end - toMinutes(e.startTime)) : 60;
      out.push({ ...blank(), title: e.title, minutes, fixed: e.startTime, place: e.location ?? '' });
      continue;
    }
    out.push({ ...blank('section'), title: e.title });
    timed.forEach((a, i) => {
      const at = a.time ?? (i === 0 ? e.startTime : null);
      const nextAt = timed.slice(i + 1).find((x) => x.time)?.time;
      const minutes = at && nextAt ? Math.max(5, toMinutes(nextAt) - toMinutes(at)) : at && end !== null && i === timed.length - 1 ? Math.max(5, end - toMinutes(at)) : 15;
      out.push({ ...blank(), title: a.title, minutes, fixed: at, place: i === 0 ? (e.location ?? '') : '' });
    });
  }
  return out;
}

export default function RunSheetsSheet({ project, events, canWrite, areaId, openId, onClose }: { project: ProjectDto; events: readonly ProjectEventDto[]; canWrite: boolean; areaId: string | null; openId?: string; onClose: () => void }) {
  const pid = project.id;
  const q = useQuery({ queryKey: key(pid), queryFn: () => api.get<{ items: RunSheetDto[] }>(`/api/projects/${pid}/runsheets`) });
  const [view, setView] = useState<View>(openId ? { kind: 'edit', id: openId } : { kind: 'list' });
  const current = view.kind !== 'list' ? q.data?.items.find((x) => x.id === view.id) : undefined;
  return (
    <Sheet open onClose={onClose} title={current?.title ?? t('rs.title')} wide>
      <div className="space-y-4" data-runsheets="">
        {view.kind !== 'list' && (
          <Button variant="ghost" onClick={() => setView(view.kind === 'live' ? { kind: 'edit', id: view.id } : { kind: 'list' })}>
            <ChevronLeft className="size-4" aria-hidden /> {t(view.kind === 'live' ? 'rs.backToPlan' : 'rs.backToList')}
          </Button>
        )}
        {view.kind === 'list' && <List pid={pid} items={q.data?.items} events={events} canWrite={canWrite} areaId={areaId} onOpen={(id) => setView({ kind: 'edit', id })} />}
        {view.kind === 'edit' && current && <Editor key={current.id} item={current} project={project} events={events} canWrite={canWrite} onLive={() => setView({ kind: 'live', id: current.id })} onGone={() => setView({ kind: 'list' })} onOpen={(id) => setView({ kind: 'edit', id })} />}
        {view.kind === 'live' && current && <Live item={current} canWrite={canWrite} />}
      </div>
    </Sheet>
  );
}

function List({ pid, items, events, canWrite, areaId, onOpen }: { pid: string; items?: RunSheetDto[]; events: readonly ProjectEventDto[]; canWrite: boolean; areaId: string | null; onOpen: (id: string) => void }) {
  const today = todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const firstDay = useMemo(() => events.filter((e) => e.startDay && e.startDay >= today && e.state !== 'cancelled').map((e) => e.startDay!).sort()[0] ?? today, [events, today]);
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(firstDay);
  const fromDay = useMemo(() => rowsFromEvents(events, day), [events, day]);
  const firstTime = fromDay.find((r) => r.fixed)?.fixed ?? '09:00';
  const [start, setStart] = useState<string | null>(null);
  const [take, setTake] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const rows = file ? [] : take && fromDay.length ? fromDay : [blank()];
      const dayEvents = events.filter((e) => e.startDay === day && e.state !== 'cancelled');
      let d = await api.post<RunSheetDto>(`/api/projects/${pid}/runsheets`, { opId: newOpId(), title: title.trim() || (file ? file.name.replace(/\.(xlsx|csv)$/i, '') : t('rs.defaultTitle')), day, start: start ?? firstTime, rows, ...(dayEvents.length === 1 ? { eventId: dayEvents[0]!.id } : {}), ...(areaId ? { areaId } : {}) });
      // ADR 0346: aus einer Tabelle anlegen
      if (file) {
        const r = await importFile(d.id, file, 'replace');
        d = r.sheet;
        toast(t('rs.imported', { n: r.imported }));
        for (const w of r.warnings) toast(w, { kind: 'error' });
      }
      queryClient.setQueryData<{ items: RunSheetDto[] }>(key(pid), (x) => ({ items: [...(x?.items ?? []), d] }));
      onOpen(d.id);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('rs.intro')}</p>
      {canWrite && (
        <section className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-runsheet-new="">
          <h3 className="font-semibold">{t('rs.new')}</h3>
          <div className="grid gap-3 sm:grid-cols-[1fr_10rem_7rem]">
            <label className="block text-sm">
              <span className="mb-1 block">{t('rs.name')}</span>
              <Input value={title} maxLength={200} placeholder={t('rs.defaultTitle')} onChange={(e) => setTitle(e.target.value)} data-runsheet-title="" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">{t('rs.day')}</span>
              <Input type="date" value={day} required onChange={(e) => e.target.value && setDay(e.target.value)} data-runsheet-day="" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">{t('rs.start')}</span>
              <Input type="time" value={start ?? firstTime} required onChange={(e) => e.target.value && setStart(e.target.value)} />
            </label>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block">{t('rs.fromFile')}</span>
            <input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block text-sm" data-runsheet-file="" />
          </label>
          {fromDay.length > 0 && !file && (
            <label className="flex min-h-11 items-center gap-2 text-sm" data-runsheet-take="">
              <input type="checkbox" className="size-4" checked={take} onChange={(e) => setTake(e.target.checked)} />
              {t('rs.takeEvents', { n: fromDay.filter((r) => r.kind === 'item').length })}
            </label>
          )}
          <Button variant="primary" disabled={busy} onClick={() => void create()} data-runsheet-create="">
            <Plus className="size-4" aria-hidden /> {t('rs.create')}
          </Button>
        </section>
      )}
      {!items ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : items.length ? (
        <ul className="space-y-2">
          {items.map((x) => (
            <li key={x.id} data-runsheet={x.id}>
              <button type="button" className="flex min-h-11 w-full flex-wrap items-center gap-2 rounded-xl border border-zinc-200 p-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" onClick={() => onOpen(x.id)}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{x.title}</span>
                  <span className="block text-xs text-zinc-500">{t('rs.listMeta', { day: formatDate(x.day), start: x.start, n: x.rows.filter((r) => r.kind === 'item').length })}</span>
                </span>
                {x.live && !x.live.finishedAt && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">
                    <Radio className="size-3" aria-hidden /> {t('rs.liveBadge')}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-zinc-500">{t('rs.none')}</p>
      )}
    </>
  );
}

const pick = (d: RunSheetDto): Draft => ({ title: d.title, day: d.day, start: d.start, notes: d.notes, rows: d.rows, columns: d.columns, eventId: d.eventId ?? null });

function Editor({ item, project, events, canWrite, onLive, onGone, onOpen }: { item: RunSheetDto; project: ProjectDto; events: readonly ProjectEventDto[]; canWrite: boolean; onLive: () => void; onGone: () => void; onOpen?: (id: string) => void }) {
  const pid = item.projectId;
  const [v, setV] = useState<Draft>(() => (canWrite ? drafts.get<Draft>(draftKey(item.id)) : undefined) ?? pick(item));
  const version = useRef(item.version);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [sharing, setSharing] = useState(false);
  const [importing, setImporting] = useState<File | null>(null);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'offline'>('idle');
  // changes from others (when I have nothing unsaved) come in as they are
  useEffect(() => {
    if (!dirty.current && item.version !== version.current) {
      version.current = item.version;
      setV(pick(item));
    }
  }, [item]);

  const save = async (next: Draft) => {
    setSaving('saving');
    try {
      const d = await api.patch<RunSheetDto>(`/api/runsheets/${item.id}`, { opId: newOpId(), expectedVersion: version.current, patch: { ...next, title: next.title.trim() || item.title } });
      version.current = d.version;
      dirty.current = false;
      drafts.clear(draftKey(item.id));
      queryClient.setQueryData<{ items: RunSheetDto[] }>(key(pid), (x) => ({ items: (x?.items ?? []).map((y) => (y.id === d.id ? d : y)) }));
      setSaving('saved');
    } catch (e) {
      // 409: someone else saved meanwhile – keep my rows, continue from the newer version
      if (e instanceof ApiError && e.status === 409 && e.body.current) {
        version.current = (e.body.current as RunSheetDto).version;
        return save(next);
      }
      setSaving('offline');
      if (!(e instanceof ApiError) || e.status >= 500) return;
      toast(e.message, { kind: 'error' });
    }
  };
  const change = (next: Draft) => {
    setV(next);
    dirty.current = true;
    drafts.set(draftKey(item.id), next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(next), 900);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (dirty.current) void save(drafts.get<Draft>(draftKey(item.id)) ?? v);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const setRow = (i: number, patch: Partial<RunSheetRow>) => change({ ...v, rows: v.rows.map((r, n) => (n === i ? { ...r, ...patch } : r)) });
  const insert = (i: number, row: RunSheetRow) => change({ ...v, rows: [...v.rows.slice(0, i), row, ...v.rows.slice(i)] });
  const move = (i: number, d: -1 | 1) => {
    const rows = [...v.rows];
    const [r] = rows.splice(i, 1);
    rows.splice(i + d, 0, r!);
    change({ ...v, rows });
  };
  const plan = usePlan({ ...item, ...v, live: null }, useNow(false));
  const byId = new Map(plan.rows.map((r) => [r.id, r]));
  // ADR 0348: Dienstleister der Arbeitsgruppe als Vorschläge neben dem, was schon im Plan steht
  const parties = usePartyHints(pid, canWrite);
  const whos = useMemo(() => [...new Set([...v.rows.map((r) => r.who.trim()), ...parties].filter(Boolean))].sort(), [v.rows, parties]);
  const ro = !canWrite;
  const fromDay = useMemo(() => rowsFromEvents(events, v.day), [events, v.day]);
  const runImport = async (mode: 'append' | 'replace') => {
    const f = importing;
    setImporting(null);
    if (!f) return;
    try {
      // unsaved edits go first, then the file
      clearTimeout(timer.current);
      if (dirty.current) await save(v);
      const r = await importFile(item.id, f, mode);
      version.current = r.sheet.version;
      dirty.current = false;
      drafts.clear(draftKey(item.id));
      setV(pick(r.sheet));
      queryClient.setQueryData<{ items: RunSheetDto[] }>(key(pid), (x) => ({ items: (x?.items ?? []).map((y) => (y.id === r.sheet.id ? r.sheet : y)) }));
      toast(t('rs.imported', { n: r.imported }));
      for (const w of r.warnings) toast(w, { kind: 'error' });
    } catch (e) {
      toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' });
    }
  };
  const setColumns = (columns: RunSheetColumn[]) => {
    const ids = new Set(columns.map((c) => c.id));
    change({ ...v, columns, rows: v.rows.map((r) => ({ ...r, extra: Object.fromEntries(Object.entries(r.extra ?? {}).filter(([k]) => ids.has(k))) })) });
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const download = (href: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = '';
    a.click();
  };
  const copyNext = async () => {
    try {
      const d = await api.post<RunSheetDto>(`/api/runsheets/${item.id}/copy`, { opId: newOpId() });
      queryClient.setQueryData<{ items: RunSheetDto[] }>(key(pid), (x) => ({ items: [...(x?.items ?? []), d] }));
      toast(t('rs.copied', { title: d.title, day: formatDate(d.day) }));
      onOpen?.(d.id);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    }
  };
  const remove = async () => {
    if (!window.confirm(t('rs.removeConfirm', { title: item.title }))) return;
    try {
      await api.post(`/api/runsheets/${item.id}/remove`, { opId: newOpId() });
      drafts.clear(draftKey(item.id));
      queryClient.setQueryData<{ items: RunSheetDto[] }>(key(pid), (x) => ({ items: (x?.items ?? []).filter((y) => y.id !== item.id) }));
      onGone();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    }
  };

  return (
    <div className="space-y-4" data-runsheet-editor={item.id}>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={onLive} data-runsheet-live="">
          <Radio className="size-4" aria-hidden /> {t(item.live && !item.live.finishedAt ? 'rs.liveOpen' : 'rs.liveMode')}
        </Button>
        <a href={`/api/runsheets/${item.id}/pdf`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800" data-runsheet-pdf="">
          <FileDown className="size-4" aria-hidden /> {t('rs.pdf')}
        </a>
        {/* klein starten: Seltenes (Tabellen, Import, Kopie) im Menü „Mehr“ */}
        <Menu label={t('rs.more')} text trigger={<span className="inline-flex items-center gap-2 text-sm font-medium" data-runsheet-more=""><MoreHorizontal className="size-4" aria-hidden /> {t('rs.more')}</span>}>
          <MenuItem onSelect={() => download(`/api/runsheets/${item.id}/export.xlsx`)} data-runsheet-xlsx="">
            <FileSpreadsheet className="size-4" aria-hidden /> {t('rs.excel')}
          </MenuItem>
          <MenuItem onSelect={() => download(`/api/runsheets/${item.id}/export.csv`)} data-runsheet-csv="">
            <FileDown className="size-4" aria-hidden /> CSV
          </MenuItem>
          {!ro && (
            <MenuItem onSelect={() => fileRef.current?.click()} data-runsheet-import-open="">
              <FileUp className="size-4" aria-hidden /> {t('rs.import')}
            </MenuItem>
          )}
          {!ro && (
            <MenuItem onSelect={() => void copyNext()} data-runsheet-copy="">
              <Copy className="size-4" aria-hidden /> {t('rs.copyNext')}
            </MenuItem>
          )}
        </Menu>
        {!ro && <input ref={fileRef} type="file" className="sr-only" tabIndex={-1} aria-hidden accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => (setImporting(e.target.files?.[0] ?? null), (e.target.value = ''))} data-runsheet-import="" />}
        {mayShare(project) && canWrite && (
          <Button onClick={() => setSharing(true)} data-runsheet-share="">
            <Share2 className="size-4" aria-hidden /> {t('rs.share')}
          </Button>
        )}
        <span className="min-w-0 flex-1 text-right text-xs text-zinc-500" role="status">
          {saving === 'saving' ? t('rs.saving') : saving === 'saved' ? t('rs.saved') : saving === 'offline' ? t('rs.offline') : ''}
        </span>
      </div>
      {sharing && <ShareDialog open onClose={() => setSharing(false)} project={project} kind="runsheet" targetId={item.id} title={item.title} />}
      {importing && (
        <div role="group" aria-label={t('rs.import')} className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--color-accent)] p-3 text-sm" data-runsheet-import-choice="">
          <span className="min-w-0 flex-1">{t('rs.importAsk', { name: importing.name, n: v.rows.length })}</span>
          <Button variant="primary" onClick={() => void runImport('append')} data-import-append="">{t('rs.importAppend')}</Button>
          <Button onClick={() => void runImport('replace')} data-import-replace="">{t('rs.importReplace')}</Button>
          <Button variant="ghost" onClick={() => setImporting(null)}>{t('common.cancel')}</Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-[1fr_10rem_7rem]">
        <label className="block text-sm">
          <span className="mb-1 block">{t('rs.name')}</span>
          <Input value={v.title} maxLength={200} disabled={ro} onChange={(e) => change({ ...v, title: e.target.value })} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t('rs.day')}</span>
          <Input type="date" value={v.day} disabled={ro} onChange={(e) => e.target.value && change({ ...v, day: e.target.value })} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t('rs.start')}</span>
          <Input type="time" value={v.start} disabled={ro} onChange={(e) => e.target.value && change({ ...v, start: e.target.value })} data-runsheet-start="" />
        </label>
      </div>
      {/* ADR 0352: Termin, zu dem der Plan gehört – bringt die Gästezahlen für Catering und Service */}
      <label className="block text-sm">
        <span className="mb-1 block">{t('rs.event')}</span>
        <Select
          value={v.eventId ?? ''}
          disabled={ro}
          onChange={(e) => {
            const ev = events.find((x) => x.id === e.target.value);
            change({ ...v, eventId: ev?.id ?? null, day: ev?.startDay ?? v.day });
          }}
          className="w-full sm:w-96"
          data-runsheet-event=""
        >
          <option value="">{t('rs.eventNone')}</option>
          {events
            .filter((e) => e.state !== 'cancelled' || e.id === v.eventId)
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
                {e.startDay ? ` · ${formatDate(e.startDay)}` : ''}
              </option>
            ))}
        </Select>
      </label>
      {item.dayFrom && v.eventId === item.eventId && v.day === item.day && (
        <p className="-mt-2 text-xs text-zinc-500" data-runsheet-dayfrom="">
          {t(item.dayFrom === 'end' ? 'rs.dayFromEnd' : item.dayOffset ? 'rs.dayFromStartN' : 'rs.dayFromStart', { n: item.dayOffset + 1 })}
        </p>
      )}
      {item.guests && item.guests.persons > 0 && v.eventId === item.eventId && <GuestNumbers guests={item.guests} />}
      <p className="text-sm text-zinc-600 dark:text-zinc-400" data-runsheet-span="">
        {t(v.rows.filter((r) => r.kind === 'item').length === 1 ? 'rs.span1' : 'rs.span', { from: clockOf(plan.start), to: clockOf(plan.end), n: v.rows.filter((r) => r.kind === 'item').length })}
      </p>
      <label className="block text-sm">
        <span className="mb-1 block">{t('rs.notes')}</span>
        <textarea value={v.notes} maxLength={5000} rows={2} disabled={ro} placeholder={t('rs.notesHint')} onChange={(e) => change({ ...v, notes: e.target.value })} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900" />
      </label>

      {(v.columns.length > 0 || !ro) && (
      <section className="space-y-2" data-runsheet-columns="">
        <div className="flex flex-wrap items-center gap-2">
          {v.columns.length > 0 && (
            <>
              <Columns3 className="size-4 text-zinc-500" aria-hidden />
              <span className="text-sm font-medium">{t('rs.columns')}</span>
            </>
          )}
          {v.columns.map((c, i) => (
            <span key={c.id} className="inline-flex items-center gap-1 rounded-full bg-zinc-100 py-0.5 pr-1 pl-1 dark:bg-zinc-800" data-runsheet-column={c.name}>
              <input value={c.name} maxLength={40} disabled={ro} aria-label={t('rs.columnName')} onChange={(e) => setColumns(v.columns.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} onBlur={(e) => !e.target.value.trim() && setColumns(v.columns.map((x, n) => (n === i ? { ...x, name: t('rs.columnN', { n: i + 1 }) } : x)))} className="w-28 rounded-full bg-transparent px-2 text-sm" />
              {!ro && (
                <button type="button" className="grid size-8 place-items-center rounded-full hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={t('rs.columnRemove', { name: c.name })} onClick={() => setColumns(v.columns.filter((_, n) => n !== i))}>
                  <X className="size-3.5" aria-hidden />
                </button>
              )}
            </span>
          ))}
          {!ro && v.columns.length < 8 && (
            <Button variant="ghost" title={t('rs.columnsHint')} onClick={() => setColumns([...v.columns, { id: localId(), name: t('rs.columnN', { n: v.columns.length + 1 }) }])} data-runsheet-column-add="">
              <Columns3 className="size-4" aria-hidden /> {t(v.columns.length ? 'rs.columnAdd' : 'rs.columnFirst')}
            </Button>
          )}
        </div>
      </section>
      )}
      <datalist id={`rs-who-${item.id}`}>
        {whos.map((w) => (
          <option key={w} value={w} />
        ))}
      </datalist>
      <ol className="space-y-2" data-runsheet-rows="">
        {v.rows.map((r, i) => {
          const p = byId.get(r.id)!;
          if (r.kind === 'section')
            return (
              <li key={r.id} className="flex items-center gap-2 rounded-xl bg-zinc-100 p-2 dark:bg-zinc-800" data-rs-edit-row={r.id} data-rs-kind="section">
                <Heading className="ml-1 size-4 shrink-0 text-zinc-500" aria-hidden />
                <Input value={r.title} maxLength={200} disabled={ro} aria-label={t('rs.sectionTitle')} placeholder={t('rs.section')} onChange={(e) => setRow(i, { title: e.target.value })} className="font-semibold" />
                {!ro && <RowTools i={i} n={v.rows.length} onMove={move} onRemove={() => change({ ...v, rows: v.rows.filter((_, n) => n !== i) })} />}
              </li>
            );
          return (
            <li key={r.id} className="rounded-xl border border-zinc-200 p-2 dark:border-zinc-800" data-rs-edit-row={r.id} data-rs-kind="item">
              <div className="flex flex-wrap items-start gap-2">
                <div className="w-32 shrink-0 text-sm tabular-nums">
                  {r.fixed !== null ? (
                    <Input type="time" value={r.fixed} disabled={ro} aria-label={t('rs.fixedAt')} onChange={(e) => e.target.value && setRow(i, { fixed: e.target.value })} data-rs-fixed="" />
                  ) : (
                    <span className={`block pt-2 font-semibold ${p.overlap ? 'text-red-700' : ''}`} data-rs-time="">{clockOf(p.start!)}</span>
                  )}
                  {p.overlap > 0 && <span className="block text-xs text-red-700" data-rs-overlap="">{t('rs.overlap', { n: p.overlap })}</span>}
                  {!ro && (
                    <button type="button" className="mt-1 flex min-h-8 items-center gap-1 text-xs text-[var(--color-accent-text)]" onClick={() => setRow(i, { fixed: r.fixed === null ? fromMinutes(p.start!) : null })} data-rs-fix="">
                      <Clock className="size-3" aria-hidden /> {t(r.fixed === null ? 'rs.fix' : 'rs.unfix')}
                    </button>
                  )}
                </div>
                <label className="w-20 shrink-0 text-xs text-zinc-500">
                  {t('rs.duration')}
                  <Input type="number" min={0} max={1440} step={5} value={r.minutes} disabled={ro} onChange={(e) => setRow(i, { minutes: Math.max(0, Math.min(1440, Math.round(Number(e.target.value) || 0))) })} data-rs-minutes="" />
                </label>
                <div className="min-w-48 flex-1 space-y-2">
                  <Input value={r.title} maxLength={200} disabled={ro} placeholder={t('rs.itemTitle')} aria-label={t('rs.itemTitle')} onChange={(e) => setRow(i, { title: e.target.value })} data-rs-title="" />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input value={r.who} maxLength={120} disabled={ro} list={`rs-who-${item.id}`} placeholder={t('rs.who')} aria-label={t('rs.who')} onChange={(e) => setRow(i, { who: e.target.value })} data-rs-who="" />
                    <Input value={r.place} maxLength={200} disabled={ro} placeholder={t('rs.place')} aria-label={t('rs.place')} onChange={(e) => setRow(i, { place: e.target.value })} />
                  </div>
                  <Input value={r.cue} maxLength={1000} disabled={ro} placeholder={t('rs.cue')} aria-label={t('rs.cue')} onChange={(e) => setRow(i, { cue: e.target.value })} data-rs-cue="" />
                  {v.columns.length > 0 && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {v.columns.map((c) => (
                        <Input key={c.id} value={r.extra?.[c.id] ?? ''} maxLength={300} disabled={ro} placeholder={c.name} aria-label={c.name} onChange={(e) => setRow(i, { extra: { ...(r.extra ?? {}), [c.id]: e.target.value } })} data-rs-extra={c.name} />
                      ))}
                    </div>
                  )}
                </div>
                {!ro && <RowTools i={i} n={v.rows.length} onMove={move} onRemove={() => change({ ...v, rows: v.rows.filter((_, n) => n !== i) })} />}
              </div>
            </li>
          );
        })}
      </ol>
      {!ro && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => insert(v.rows.length, blank())} data-rs-add="">
            <Plus className="size-4" aria-hidden /> {t('rs.addItem')}
          </Button>
          <Button variant="ghost" onClick={() => insert(v.rows.length, blank('section'))} data-rs-add-section="">
            <Heading className="size-4" aria-hidden /> {t('rs.addSection')}
          </Button>
          {fromDay.length > 0 && (
            <Button variant="ghost" onClick={() => change({ ...v, rows: [...v.rows, ...rowsFromEvents(events, v.day)] })} data-rs-take="">
              <ListPlus className="size-4" aria-hidden /> {t('rs.takeAgain')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => void remove()} className="ml-auto text-red-700">
            <Trash2 className="size-4" aria-hidden /> {t('rs.remove')}
          </Button>
        </div>
      )}
    </div>
  );
}

function RowTools({ i, n, onMove, onRemove }: { i: number; n: number; onMove: (i: number, d: -1 | 1) => void; onRemove: () => void }) {
  const cls = 'grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800';
  return (
    <div className="flex shrink-0 items-center">
      <button type="button" className={cls} disabled={i === 0} onClick={() => onMove(i, -1)} aria-label={t('rs.up')}>
        <ArrowUp className="size-4" aria-hidden />
      </button>
      <button type="button" className={cls} disabled={i === n - 1} onClick={() => onMove(i, 1)} aria-label={t('rs.down')}>
        <ArrowDown className="size-4" aria-hidden />
      </button>
      <button type="button" className={cls} onClick={onRemove} aria-label={t('rs.removeRow')}>
        <Trash2 className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** Live on the day: big banner, the four controls, the table with forecast times */
function Live({ item, canWrite }: { item: RunSheetDto; canWrite: boolean }) {
  const running = !!item.live && !item.live.finishedAt;
  const now = useNow(!!item.live);
  const plan = usePlan(item, now);
  const [busy, setBusy] = useState(false);
  const act = async (action: 'start' | 'next' | 'back' | 'reset') => {
    if (action === 'reset' && !window.confirm(t('rs.resetConfirm'))) return;
    setBusy(true);
    try {
      const d = await api.post<RunSheetDto>(`/api/runsheets/${item.id}/live`, { opId: newOpId(), action, from: item.live?.currentId ?? null });
      queryClient.setQueryData<{ items: RunSheetDto[] }>(key(item.projectId), (x) => ({ items: (x?.items ?? []).map((y) => (y.id === d.id ? d : y)) }));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4" data-runsheet-livemode={item.id}>
      {!item.live && <Notice>{t('rs.liveIntro')}</Notice>}
      <LiveBanner sheet={item} plan={plan} />
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          {!running ? (
            <Button variant="primary" busy={busy} onClick={() => void act('start')} data-rs-start="">
              <Play className="size-4" aria-hidden /> {t(item.live?.finishedAt ? 'rs.startAgain' : 'rs.startLive')}
            </Button>
          ) : (
            <Button variant="primary" busy={busy} onClick={() => void act('next')} className="min-w-40" data-rs-next-btn="">
              <SkipForward className="size-4" aria-hidden /> {t(plan.nextId ? 'rs.nextBtn' : 'rs.finishBtn')}
            </Button>
          )}
          {item.live && item.live.log.length > 0 && (
            <Button busy={busy} onClick={() => void act('back')} data-rs-back="">
              <SkipBack className="size-4" aria-hidden /> {t('rs.backBtn')}
            </Button>
          )}
          {item.live && (
            <Button variant="ghost" busy={busy} onClick={() => void act('reset')} data-rs-reset="">
              {running ? <Pause className="size-4" aria-hidden /> : <RotateCcw className="size-4" aria-hidden />} {t('rs.resetBtn')}
            </Button>
          )}
        </div>
      )}
      <RunTable sheet={item} plan={plan} />
    </div>
  );
}
