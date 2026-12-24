import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, FileDown, FileSpreadsheet, FileUp, Minus, Plus, Search, Trash2 } from 'lucide-react';
import type { EventListDto, MaterialCount, MaterialImportDto, MaterialListDto, MaterialRow } from '@werft/contracts';
import { formatDate, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { EmptyState } from '../../ui/Tool.js';
import { usePartyHints } from '../providers/ProviderPicker.js';

/**
 * ADR 0347: List of materials and rentals in the resource tool. Planning (what, how much, from whom), output
 * and return count on the mobile phone with large buttons – several people at the same time; missing quantity =
 * out − back − defective. Packing list and return as PDF (also per supplier), Excel/CSV back and forth.
 */
type Mode = 'plan' | 'out' | 'back';
type Draft = Pick<MaterialListDto, 'title' | 'outDay' | 'backDay' | 'notes' | 'rows' | 'eventId'>;
const key = (pid: string) => ['p', pid, 'resources', 'materials'] as const;
const draftKey = (id: string) => `material:${id}`;
const localId = () => Math.random().toString(36).slice(2, 10);
const ZERO: MaterialCount = { out: 0, back: 0, broken: 0 };
const missing = (c: MaterialCount) => Math.max(0, c.out - c.back - c.broken);
const blank = (group = ''): MaterialRow => ({ id: localId(), name: '', group, supplier: '', qty: 1, note: '' });
const fail = (e: unknown) => toast(e instanceof ApiError || e instanceof Error ? e.message : t('error.generic'), { kind: 'error' });

async function importFile(pid: string, id: string, file: File, mode: 'append' | 'replace') {
  const r = await fetch(`/api/projects/${pid}/materials/${id}/import?opId=${newOpId()}&mode=${mode}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(file.name) }, body: file });
  const data = (await r.json()) as MaterialImportDto & { message?: string };
  if (!r.ok) throw new Error(data.message ?? t('error.generic'));
  return data;
}
const put = (pid: string, d: MaterialListDto) => queryClient.setQueryData<{ items: MaterialListDto[] }>(key(pid), (x) => ({ items: (x?.items ?? []).some((y) => y.id === d.id) ? x!.items.map((y) => (y.id === d.id ? d : y)) : [...(x?.items ?? []), d] }));

export default function MaterialLists({ pid, canWrite, areaId, openId }: { pid: string; canWrite: boolean; areaId: string | null; openId?: string }) {
  const q = useQuery({ queryKey: key(pid), queryFn: () => api.get<{ items: MaterialListDto[] }>(`/api/projects/${pid}/materials`) });
  const [open, setOpen] = useState<string | null>(openId ?? null);
  const current = q.data?.items.find((x) => x.id === open);
  if (current)
    return (
      <div className="space-y-4" data-materials="">
        <Button variant="ghost" onClick={() => setOpen(null)}>
          <ChevronLeft className="size-4" aria-hidden /> {t('mat.backToList')}
        </Button>
        <Editor key={current.id} pid={pid} item={current} canWrite={canWrite} onGone={() => setOpen(null)} />
      </div>
    );
  return <List pid={pid} items={q.data?.items} canWrite={canWrite} areaId={areaId} onOpen={setOpen} />;
}

function totals(l: Pick<MaterialListDto, 'rows' | 'counts'>) {
  const x = { qty: 0, out: 0, back: 0, broken: 0, missing: 0 };
  for (const r of l.rows) {
    const c = { ...ZERO, ...(l.counts[r.id] ?? {}) };
    x.qty += r.qty;
    x.out += c.out;
    x.back += c.back;
    x.broken += c.broken;
    x.missing += missing(c);
  }
  return x;
}

function List({ pid, items, canWrite, areaId, onOpen }: { pid: string; items?: MaterialListDto[]; canWrite: boolean; areaId: string | null; onOpen: (id: string) => void }) {
  const [title, setTitle] = useState('');
  const [outDay, setOut] = useState('');
  const [backDay, setBack] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      let d = await api.post<MaterialListDto>(`/api/projects/${pid}/materials`, { opId: newOpId(), title: title.trim() || (file ? file.name.replace(/\.(xlsx|csv)$/i, '') : t('mat.defaultTitle')), outDay: outDay || null, backDay: backDay || null, rows: file ? [] : [blank()], ...(areaId ? { areaId } : {}) });
      if (file) {
        const r = await importFile(pid, d.id, file, 'replace');
        d = r.list;
        toast(t('mat.imported', { n: r.imported }));
        for (const w of r.warnings) toast(w, { kind: 'error' });
      }
      put(pid, d);
      onOpen(d.id);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4" data-materials="">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('mat.intro')}</p>
      {canWrite && (
        <section className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-material-new="">
          <h3 className="font-semibold">{t('mat.new')}</h3>
          <div className="grid gap-3 sm:grid-cols-[1fr_10rem_10rem]">
            <label className="block text-sm">
              <span className="mb-1 block">{t('mat.title')}</span>
              <Input value={title} maxLength={200} placeholder={t('mat.defaultTitle')} onChange={(e) => setTitle(e.target.value)} data-material-title="" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">{t('mat.outDay')}</span>
              <Input type="date" value={outDay} onChange={(e) => setOut(e.target.value)} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">{t('mat.backDay')}</span>
              <Input type="date" value={backDay} onChange={(e) => setBack(e.target.value)} />
            </label>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block">{t('mat.fromFile')}</span>
            <input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block text-sm" data-material-file="" />
          </label>
          <Button variant="primary" disabled={busy} onClick={() => void create()} data-material-create="">
            <Plus className="size-4" aria-hidden /> {t('mat.create')}
          </Button>
        </section>
      )}
      {!items ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : items.length ? (
        <ul className="space-y-2">
          {items.map((x) => {
            const s = totals(x);
            return (
              <li key={x.id} data-material-list={x.id}>
                <button type="button" onClick={() => onOpen(x.id)} className="flex min-h-11 w-full flex-wrap items-center gap-2 rounded-xl border border-zinc-200 p-3 text-left hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{x.title}</span>
                    <span className="block text-xs text-zinc-500">{[x.outDay ? t('mat.outOn', { day: formatDate(x.outDay) }) : null, x.backDay ? t('mat.backOn', { day: formatDate(x.backDay) }) : null, t('mat.rowsN', { n: x.rows.length })].filter(Boolean).join(' · ')}</span>
                  </span>
                  {s.missing + s.broken > 0 && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">{t('mat.issues', { n: s.missing + s.broken })}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState>{t('mat.none')}</EmptyState>
      )}
    </div>
  );
}

const pick = (d: MaterialListDto): Draft => ({ title: d.title, outDay: d.outDay, backDay: d.backDay, notes: d.notes, rows: d.rows, eventId: d.eventId ?? null });

function Editor({ pid, item, canWrite, onGone }: { pid: string; item: MaterialListDto; canWrite: boolean; onGone: () => void }) {
  const events = useQuery({ queryKey: ['p', pid, 'events', 'list'], queryFn: () => api.get<EventListDto>(`/api/projects/${pid}/events`), retry: false }).data?.items ?? [];
  const [mode, setMode] = useState<Mode>('plan');
  const [v, setV] = useState<Draft>(() => (canWrite ? drafts.get<Draft>(draftKey(item.id)) : undefined) ?? pick(item));
  const version = useRef(item.version);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [find, setFind] = useState('');
  const [importing, setImporting] = useState<File | null>(null);
  const [supplier, setSupplier] = useState('');
  const [counts, setCounts] = useState(item.counts);
  useEffect(() => setCounts(item.counts), [item.counts]);
  useEffect(() => {
    if (!dirty.current && item.version !== version.current) {
      version.current = item.version;
      setV(pick(item));
    }
  }, [item]);
  const save = async (next: Draft): Promise<void> => {
    setSaving('saving');
    try {
      const d = await api.patch<MaterialListDto>(`/api/projects/${pid}/materials/${item.id}`, { opId: newOpId(), expectedVersion: version.current, patch: { ...next, title: next.title.trim() || item.title } });
      version.current = d.version;
      dirty.current = false;
      drafts.clear(draftKey(item.id));
      put(pid, d);
      setSaving('saved');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body.current) {
        version.current = (e.body.current as MaterialListDto).version;
        return save(next);
      }
      setSaving('idle');
      fail(e);
    }
  };
  const change = (next: Draft) => {
    setV(next);
    dirty.current = true;
    drafts.set(draftKey(item.id), next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(next), 800);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (dirty.current) void save(drafts.get<Draft>(draftKey(item.id)) ?? v);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const ro = !canWrite;
  const setRow = (i: number, patch: Partial<MaterialRow>) => change({ ...v, rows: v.rows.map((r, n) => (n === i ? { ...r, ...patch } : r)) });
  const count = async (rowId: string, field: keyof MaterialCount, step: { delta?: number; value?: number }) => {
    // the plan goes first, so the row exists on the server
    if (dirty.current) (clearTimeout(timer.current), await save(v));
    const before = { ...ZERO, ...(counts[rowId] ?? {}) };
    const guess = { ...before, [field]: Math.max(0, step.value ?? before[field] + (step.delta ?? 0)) };
    setCounts((c) => ({ ...c, [rowId]: guess }));
    try {
      const d = await api.post<MaterialListDto>(`/api/projects/${pid}/materials/${item.id}/count`, { opId: newOpId(), rowId, field, ...step });
      put(pid, d);
      setCounts(d.counts);
    } catch (e) {
      setCounts((c) => ({ ...c, [rowId]: before }));
      fail(e);
    }
  };
  const runImport = async (m: 'append' | 'replace') => {
    const f = importing;
    setImporting(null);
    if (!f) return;
    try {
      clearTimeout(timer.current);
      if (dirty.current) await save(v);
      const r = await importFile(pid, item.id, f, m);
      version.current = r.list.version;
      dirty.current = false;
      drafts.clear(draftKey(item.id));
      setV(pick(r.list));
      put(pid, r.list);
      toast(t('mat.imported', { n: r.imported }));
      for (const w of r.warnings) toast(w, { kind: 'error' });
    } catch (e) {
      fail(e);
    }
  };
  const remove = async () => {
    if (!window.confirm(t('mat.removeConfirm', { title: item.title }))) return;
    try {
      await api.post(`/api/projects/${pid}/materials/${item.id}/remove`, { opId: newOpId() });
      drafts.clear(draftKey(item.id));
      queryClient.setQueryData<{ items: MaterialListDto[] }>(key(pid), (x) => ({ items: (x?.items ?? []).filter((y) => y.id !== item.id) }));
      onGone();
    } catch (e) {
      fail(e);
    }
  };
  const groups = useMemo(() => [...new Set(v.rows.map((r) => r.group.trim()).filter(Boolean))].sort(), [v.rows]);
  const suppliers = useMemo(() => [...new Set(v.rows.map((r) => r.supplier.trim()).filter(Boolean))].sort(), [v.rows]);
  // ADR 0348: Service providers of the workspace as proposals
  const parties = usePartyHints(pid, canWrite);
  const supplierHints = useMemo(() => [...new Set([...suppliers, ...parties])].sort(), [suppliers, parties]);
  const s = totals({ rows: v.rows, counts });
  const needle = find.trim().toLowerCase();
  const shown = v.rows.map((r, i) => ({ r, i })).filter(({ r }) => !needle || [r.name, r.group, r.supplier].join(' ').toLowerCase().includes(needle));
  const pdf = (kind: 'pack' | 'return') => `/api/projects/${pid}/materials/${item.id}/pdf?kind=${kind}${supplier ? `&supplier=${encodeURIComponent(supplier)}` : ''}`;
  const btn = 'grid size-11 shrink-0 place-items-center rounded-lg border border-zinc-300 bg-white text-lg hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900';

  return (
    <div className="space-y-4" data-material-editor={item.id}>
      <div className="grid gap-3 sm:grid-cols-[1fr_10rem_10rem]">
        <label className="block text-sm">
          <span className="mb-1 block">{t('mat.title')}</span>
          <Input value={v.title} maxLength={200} disabled={ro} onChange={(e) => change({ ...v, title: e.target.value })} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t('mat.outDay')}</span>
          <Input type="date" value={v.outDay ?? ''} disabled={ro} onChange={(e) => change({ ...v, outDay: e.target.value || null })} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t('mat.backDay')}</span>
          <Input type="date" value={v.backDay ?? ''} disabled={ro} onChange={(e) => change({ ...v, backDay: e.target.value || null })} />
        </label>
      </div>
      {/* ADR 0352: Date to which the list belongs */}
      <label className="block text-sm">
        <span className="mb-1 block">{t('rs.event')}</span>
        <Select
          value={v.eventId ?? ''}
          disabled={ro}
          onChange={(e) => {
            const ev = events.find((x) => x.id === e.target.value);
            change({ ...v, eventId: ev?.id ?? null, outDay: v.outDay ?? ev?.startDay ?? null, backDay: v.backDay ?? ev?.endDay ?? ev?.startDay ?? null });
          }}
          className="w-full sm:w-96"
          data-material-event=""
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
      <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5" data-material-totals="">
        {([['qty', s.qty], ['out', s.out], ['back', s.back], ['broken', s.broken], ['missing', s.missing]] as const).map(([k, n]) => (
          <div key={k} className={`rounded-xl p-2 ${(k === 'broken' || k === 'missing') && n ? 'bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-200' : 'bg-zinc-50 dark:bg-zinc-900'}`} data-material-total={k}>
            <dt className="text-xs text-zinc-500">{t(`mat.t.${k}`)}</dt>
            <dd className="text-xl font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label={t('mat.modes')} className="flex gap-1">
          {(['plan', 'out', 'back'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)} data-material-mode={m} className={`min-h-11 rounded-lg px-3 text-sm ${mode === m ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}>
              {t(`mat.mode.${m}`)}
            </button>
          ))}
        </div>
        <span className="relative ml-auto">
          <Search className="pointer-events-none absolute top-3.5 left-3 size-4 text-zinc-400" aria-hidden />
          <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('mat.find')} aria-label={t('mat.find')} className="w-48 pl-8" />
        </span>
      </div>

      {mode === 'plan' ? (
        <>
          <datalist id={`mat-g-${item.id}`}>{groups.map((g) => <option key={g} value={g} />)}</datalist>
          <datalist id={`mat-s-${item.id}`}>{supplierHints.map((g) => <option key={g} value={g} />)}</datalist>
          <ul className="space-y-2" data-material-rows="">
            {shown.map(({ r, i }) => (
              <li key={r.id} className="grid gap-2 rounded-xl border border-zinc-200 p-2 sm:grid-cols-[8rem_1fr_5rem_10rem_1fr_auto] dark:border-zinc-800" data-material-row={r.name}>
                <Input value={r.group} maxLength={60} disabled={ro} list={`mat-g-${item.id}`} placeholder={t('mat.group')} aria-label={t('mat.group')} onChange={(e) => setRow(i, { group: e.target.value })} />
                <Input value={r.name} maxLength={200} disabled={ro} placeholder={t('mat.name')} aria-label={t('mat.name')} onChange={(e) => setRow(i, { name: e.target.value })} data-material-name="" />
                <Input type="number" min={0} max={100000} value={r.qty} disabled={ro} aria-label={t('mat.qty')} onChange={(e) => setRow(i, { qty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} data-material-qty="" />
                <Input value={r.supplier} maxLength={120} disabled={ro} list={`mat-s-${item.id}`} placeholder={t('mat.supplier')} aria-label={t('mat.supplier')} onChange={(e) => setRow(i, { supplier: e.target.value })} />
                <Input value={r.note} maxLength={500} disabled={ro} placeholder={t('mat.note')} aria-label={t('mat.note')} onChange={(e) => setRow(i, { note: e.target.value })} />
                {!ro && (
                  <button type="button" className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('mat.removeRow', { name: r.name || '–' })} onClick={() => change({ ...v, rows: v.rows.filter((_, n) => n !== i) })}>
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!ro && (
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => change({ ...v, rows: [...v.rows, blank(v.rows[v.rows.length - 1]?.group ?? '')] })} data-material-add="">
                <Plus className="size-4" aria-hidden /> {t('mat.addRow')}
              </Button>
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <FileUp className="size-4" aria-hidden /> {t('mat.import')}
                <input type="file" className="sr-only" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => (setImporting(e.target.files?.[0] ?? null), (e.target.value = ''))} data-material-import="" />
              </label>
              <span className="ml-auto text-xs text-zinc-500" role="status">{saving === 'saving' ? t('rs.saving') : saving === 'saved' ? t('rs.saved') : ''}</span>
            </div>
          )}
          {importing && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--color-accent)] p-3 text-sm">
              <span className="min-w-0 flex-1">{t('mat.importAsk', { name: importing.name, n: v.rows.length })}</span>
              <Button variant="primary" onClick={() => void runImport('append')} data-material-append="">{t('rs.importAppend')}</Button>
              <Button onClick={() => void runImport('replace')}>{t('rs.importReplace')}</Button>
              <Button variant="ghost" onClick={() => setImporting(null)}>{t('common.cancel')}</Button>
            </div>
          )}
        </>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800" data-material-count={mode}>
          {shown.map(({ r }) => {
            const c = { ...ZERO, ...(counts[r.id] ?? {}) };
            const done = mode === 'out' ? c.out >= r.qty : c.back + c.broken >= c.out && c.out > 0;
            const miss = missing(c);
            return (
              <li key={r.id} className={`flex flex-wrap items-center gap-3 px-3 py-2 ${done ? 'bg-emerald-50 dark:bg-emerald-950/40' : ''}`} data-count-row={r.name}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium break-words">{r.name || '–'}</span>
                  <span className="block text-xs text-zinc-500">{[r.group, r.supplier].filter(Boolean).join(' · ')}</span>
                </span>
                {mode === 'out' ? (
                  <span className="flex items-center gap-2">
                    <button type="button" className={btn} disabled={ro || c.out === 0} aria-label={t('mat.minus', { name: r.name })} onClick={() => void count(r.id, 'out', { delta: -1 })}><Minus className="size-4" aria-hidden /></button>
                    <span className="w-20 text-center text-lg font-semibold tabular-nums" data-count-out={c.out}>{c.out} / {r.qty}</span>
                    <button type="button" className={btn} disabled={ro} aria-label={t('mat.plus', { name: r.name })} onClick={() => void count(r.id, 'out', { delta: 1 })} data-count-plus=""><Plus className="size-4" aria-hidden /></button>
                    <Button variant="ghost" disabled={ro || c.out === r.qty} onClick={() => void count(r.id, 'out', { value: r.qty })} data-count-all="">{t('mat.all')}</Button>
                  </span>
                ) : (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-zinc-500">{t('mat.backOf', { n: c.out })}</span>
                    <button type="button" className={btn} disabled={ro || c.back === 0} aria-label={t('mat.backMinus', { name: r.name })} onClick={() => void count(r.id, 'back', { delta: -1 })}><Minus className="size-4" aria-hidden /></button>
                    <span className="w-10 text-center text-lg font-semibold tabular-nums" data-count-back={c.back}>{c.back}</span>
                    <button type="button" className={btn} disabled={ro} aria-label={t('mat.backPlus', { name: r.name })} onClick={() => void count(r.id, 'back', { delta: 1 })}><Plus className="size-4" aria-hidden /></button>
                    <Button variant="ghost" disabled={ro || c.back === Math.max(0, c.out - c.broken)} onClick={() => void count(r.id, 'back', { value: Math.max(0, c.out - c.broken) })} data-count-allback="">{t('mat.allBack')}</Button>
                    <label className="inline-flex items-center gap-1 text-sm">
                      {t('mat.broken')}
                      <Input type="number" min={0} value={c.broken} disabled={ro} onChange={(e) => void count(r.id, 'broken', { value: Math.max(0, Math.round(Number(e.target.value) || 0)) })} className="w-20" data-count-broken="" />
                    </label>
                    {miss > 0 && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white" data-count-missing={miss}>{t('mat.missingN', { n: miss })}</span>}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
        {suppliers.length > 0 && (
          <Select value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label={t('mat.forSupplier')} className="w-48">
            <option value="">{t('mat.allSuppliers')}</option>
            {suppliers.map((x) => <option key={x} value={x}>{x}</option>)}
          </Select>
        )}
        <a href={pdf('pack')} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" data-material-pdf-pack="">
          <FileDown className="size-4" aria-hidden /> {t('mat.pdfPack')}
        </a>
        <a href={pdf('return')} download className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" data-material-pdf-return="">
          <FileDown className="size-4" aria-hidden /> {t('mat.pdfReturn')}
        </a>
        <a href={`/api/projects/${pid}/materials/${item.id}/export.xlsx`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" data-material-xlsx="">
          <FileSpreadsheet className="size-4" aria-hidden /> {t('rs.excel')}
        </a>
        <a href={`/api/projects/${pid}/materials/${item.id}/export.csv`} download className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">CSV</a>
        {!ro && (
          <Button variant="ghost" onClick={() => void remove()} className="ml-auto text-red-700">
            <Trash2 className="size-4" aria-hidden /> {t('mat.remove')}
          </Button>
        )}
      </div>
    </div>
  );
}
