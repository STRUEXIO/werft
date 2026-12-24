import '../../i18n/deLazy.js';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, Copy, FileDown, ImagePlus, Link2, Maximize2, Minus, Plus, RotateCcw, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { PLAN_COLORS, type PlanColor, type PlanDto, type PlanElement, type PlanKind, type PlanSeatingDto, type ProjectDto, type ProjectEventDto } from '@werft/contracts';
import { choicesText, effectiveElement, markerNumbers, planTotals } from '@werft/domain';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { usePartyHints } from '../providers/ProviderPicker.js';
import { mayShare, ShareDialog } from '../share/ShareDialog.js';
import { PLAN_COLORS_CSS, PlanCanvas } from './PlanCanvas.js';
import { KIND_ICONS, PALETTE } from './planKinds.js';
import { GuestListSection, TableGuests, UnseatedBar, usePlanGuests } from './PlanSeating.js';

/**
 * ADR 0357: Draw plan. Put items out of the bar, drag them, enlarge them at the corner, rotate them on the
 * handle; on the right, the information about the selected item (or plan) is automatically saved shortly after
 * each change; someone else changes at the same time, the editor takes its stand and says it.
 */
type Meta = Pick<PlanDto, 'title' | 'grid' | 'notes' | 'eventId' | 'width' | 'height'>;
type Drag =
  | { mode: 'move'; start: { x: number; y: number }; orig: Map<string, { x: number; y: number }>; moved: boolean }
  | { mode: 'resize'; id: string }
  | { mode: 'rotate'; id: string };
const key = (pid: string) => ['p', pid, 'plans'] as const;
const localId = () => Math.random().toString(36).slice(2, 10);
const metaOf = (p: PlanDto): Meta => ({ title: p.title, grid: p.grid, notes: p.notes, eventId: p.eventId, width: p.width, height: p.height });
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const SQUARE: readonly PlanKind[] = ['round', 'marker'];

/** new elements: meaningful size and a consecutive name */
export function newElement(kind: PlanKind, at: { x: number; y: number }, existing: readonly PlanElement[]): PlanElement {
  const n = (k: PlanKind[]) => existing.filter((e) => k.includes(e.kind)).length + 1;
  const base = { id: localId(), kind, x: at.x, y: at.y, rot: 0, seats: 0, color: 'neutral' as PlanColor, who: '', note: '', label: '' };
  switch (kind) {
    case 'round':
      return { ...base, w: 120, h: 120, seats: 8, label: t('plans.tableN', { n: n(['round', 'rect']) }) };
    case 'rect':
      return { ...base, w: 200, h: 80, seats: 8, label: t('plans.tableN', { n: n(['round', 'rect']) }) };
    case 'row':
      return { ...base, w: 300, h: 24, seats: 10, label: t('plans.rowN', { n: String.fromCharCode(64 + Math.min(26, n(['row']))) }) };
    case 'area':
      return { ...base, w: 400, h: 260, color: 'blue', label: t('plans.kind.area') };
    case 'stage':
      return { ...base, w: 300, h: 100, color: 'violet', label: t('plans.stageLabel') };
    case 'marker':
      return { ...base, w: 32, h: 32, color: 'red' };
    case 'text':
      return { ...base, w: 220, h: 40, label: t('plans.kind.text') };
    case 'wall':
      return { ...base, w: 300, h: 10 };
  }
}

async function uploadBackground(pid: string, id: string, blob: Blob) {
  const r = await fetch(`/api/projects/${pid}/plans/${id}/background?opId=${newOpId()}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-werft-upload': '1' }, body: blob });
  const data = (await r.json()) as PlanDto & { message?: string };
  if (!r.ok) throw new ApiError(r.status, { code: 'upload_failed', message: data.message ?? t('error.generic') } as never);
  return data;
}

export function PlanEditor({ project, plan, canDraw, events, onBack }: { project: ProjectDto; plan: PlanDto; canDraw: boolean; events: readonly ProjectEventDto[]; onBack: () => void }) {
  const pid = project.id;
  const [els, setEls] = useState<PlanElement[]>(plan.elements);
  const [meta, setMeta] = useState<Meta>(() => metaOf(plan));
  const [bg, setBg] = useState(plan.backgroundUrl);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [status, setStatus] = useState<'saved' | 'pending' | 'saving'>('saved');
  const [sharing, setSharing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [pdfPick, setPdfPick] = useState<{ doc: import('../files/pdf.js').PdfDoc; page: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useRef(plan.version);
  const dirty = useRef(false);
  const drag = useRef<Drag | null>(null);
  const history = useRef<PlanElement[][]>([]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ els, meta });
  latest.current = { els, meta };
  const parties = usePartyHints(pid, canDraw);
  const whoOptions = useMemo(() => [...new Set([...els.map((e) => e.who.trim()), ...parties].filter(Boolean))].sort(), [els, parties]);
  const numbers = markerNumbers(els);
  const one = sel.size === 1 ? els.find((e) => sel.has(e.id)) : undefined;
  // ADR 0357 Part 2: Tables of the guest list – with personal data immediately up-to-date, otherwise the figures of the plan
  const guests = usePlanGuests(pid, meta.eventId, true);
  const seating: PlanSeatingDto | null = meta.eventId ? (guests.local ?? (plan.eventId === meta.eventId ? plan.seating : null)) : null;
  const linkedIds = new Set(els.map((e) => e.tableId).filter((x): x is string => !!x));
  const totals = planTotals(els.map((e) => effectiveElement(e, seating?.tables)));

  // accept foreign changes, as long as nothing is open here
  useEffect(() => {
    if (plan.version > version.current && !dirty.current && !drag.current) {
      version.current = plan.version;
      setEls(plan.elements);
      setMeta(metaOf(plan));
      setBg(plan.backgroundUrl);
    }
  }, [plan]);

  const save = useCallback(async () => {
    if (!dirty.current) return;
    dirty.current = false;
    setStatus('saving');
    const { els: elements, meta: m } = latest.current;
    try {
      const d = await api.patch<PlanDto>(`/api/projects/${pid}/plans/${plan.id}`, { opId: newOpId(), expectedVersion: version.current, patch: { ...m, title: m.title.trim() || t('plans.untitled'), elements } });
      version.current = d.version;
      queryClient.setQueryData<{ items: PlanDto[]; canDraw: boolean }>(key(pid), (x) => (x ? { ...x, items: x.items.map((p) => (p.id === d.id ? d : p)) } : x));
      setStatus(dirty.current ? 'pending' : 'saved');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const d = await api.get<PlanDto>(`/api/projects/${pid}/plans/${plan.id}`);
        version.current = d.version;
        setEls(d.elements);
        setMeta(metaOf(d));
        setBg(d.backgroundUrl);
        toast(t('plans.conflict'), { kind: 'error' });
        setStatus('saved');
      } else {
        dirty.current = true;
        setStatus('pending');
        fail(e);
      }
    }
  }, [pid, plan.id]);

  // save shortly after the last change; leave immediately
  useEffect(() => {
    if (status !== 'pending') return;
    const id = window.setTimeout(() => void save(), 700);
    return () => window.clearTimeout(id);
  }, [status, els, meta, save]);
  useEffect(() => () => void save(), [save]);

  const touch = () => {
    dirty.current = true;
    setStatus('pending');
  };
  const change = (next: PlanElement[], remember = true) => {
    if (remember) history.current = [...history.current.slice(-49), els];
    setEls(next);
    touch();
  };
  const patchOne = (id: string, p: Partial<PlanElement>) => change(els.map((e) => (e.id === id ? { ...e, ...p } : e)));
  const setM = (p: Partial<Meta>) => {
    setMeta((m) => ({ ...m, ...p }));
    touch();
  };
  const undo = () => {
    const prev = history.current.pop();
    if (prev) change(prev, false);
  };
  const snap = (v: number) => (meta.grid && !bg ? Math.round(v / 10) * 10 : Math.round(v));

  const toPlan = (ev: { clientX: number; clientY: number }) => {
    const svg = svgRef.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return { x: 0, y: 0 };
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };

  // Drag, size, turn – all over the window so that fast movements do not break off
  useEffect(() => {
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const p = toPlan(ev);
      const { els: cur } = latest.current;
      if (d.mode === 'move') {
        const dx = p.x - d.start.x, dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) < 3) return;
        d.moved = true;
        setEls(cur.map((e) => (d.orig.has(e.id) ? { ...e, x: snap(d.orig.get(e.id)!.x + dx), y: snap(d.orig.get(e.id)!.y + dy) } : e)));
      } else {
        const e = cur.find((x) => x.id === d.id);
        if (!e) return;
        const a = (e.rot * Math.PI) / 180;
        const vx = p.x - e.x, vy = p.y - e.y;
        if (d.mode === 'resize') {
          // in element coordinates; the centre remains
          const lx = vx * Math.cos(a) + vy * Math.sin(a), ly = -vx * Math.sin(a) + vy * Math.cos(a);
          let w = Math.max(10, snap(Math.abs(lx) * 2)), h = Math.max(e.kind === 'wall' ? 4 : 10, snap(Math.abs(ly) * 2));
          if (SQUARE.includes(e.kind)) w = h = Math.max(w, h);
          setEls(cur.map((x) => (x.id === e.id ? { ...x, w, h } : x)));
        } else {
          let deg = (Math.atan2(vy, vx) * 180) / Math.PI + 90;
          if (!ev.shiftKey) deg = Math.round(deg / 15) * 15;
          deg = ((Math.round(deg) % 360) + 360) % 360;
          setEls(cur.map((x) => (x.id === e.id ? { ...x, rot: deg > 180 ? deg - 360 : deg } : x)));
        }
      }
    };
    const up = () => {
      const d = drag.current;
      drag.current = null;
      if (d && (d.mode !== 'move' || d.moved)) touch();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [meta.grid, bg]);

  const onElementDown = (ev: ReactPointerEvent<SVGGElement>, el: PlanElement) => {
    ev.stopPropagation();
    const next = ev.shiftKey || ev.metaKey || ev.ctrlKey ? new Set(sel) : sel.has(el.id) ? new Set(sel) : new Set<string>();
    if ((ev.shiftKey || ev.metaKey || ev.ctrlKey) && sel.has(el.id)) next.delete(el.id);
    else next.add(el.id);
    setSel(next);
    if (!canDraw) return;
    history.current = [...history.current.slice(-49), els];
    drag.current = { mode: 'move', start: toPlan(ev), orig: new Map(els.filter((e) => next.has(e.id)).map((e) => [e.id, { x: e.x, y: e.y }])), moved: false };
  };
  const startHandle = (mode: 'resize' | 'rotate', id: string) => (ev: ReactPointerEvent) => {
    ev.stopPropagation();
    history.current = [...history.current.slice(-49), els];
    drag.current = { mode, id };
  };

  const add = (kind: PlanKind) => {
    const box = svgRef.current?.closest('[data-plan-viewport]')?.getBoundingClientRect();
    const svgBox = svgRef.current?.getBoundingClientRect();
    // in the middle of the visible section
    let at = { x: meta.width / 2, y: meta.height / 2 };
    if (box && svgBox) at = toPlan({ clientX: Math.max(box.left, svgBox.left) + Math.min(box.width, svgBox.width) / 2, clientY: Math.max(box.top, svgBox.top) + Math.min(box.height, svgBox.height) / 2 });
    const off = (els.length % 5) * 20;
    const e = newElement(kind, { x: snap(at.x + off), y: snap(at.y + off) }, els);
    change([...els, e]);
    setSel(new Set([e.id]));
  };
  const removeSelected = () => {
    if (!sel.size) return;
    change(els.filter((e) => !sel.has(e.id)));
    setSel(new Set());
  };
  const duplicate = () => {
    const copies = els.filter((e) => sel.has(e.id)).map((e) => ({ ...e, id: localId(), x: e.x + 30, y: e.y + 30 }));
    if (!copies.length) return;
    change([...els, ...copies]);
    setSel(new Set(copies.map((c) => c.id)));
  };

  // Keyboard: Remove, Arrows, Ctrl+D, Ctrl+Z, Esc
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target as HTMLElement | null)?.isContentEditable) return;
      if (ev.key === 'Escape') return setSel(new Set());
      if (!canDraw) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') return (ev.preventDefault(), undo());
      if (!sel.size) return;
      if (ev.key === 'Delete' || ev.key === 'Backspace') return (ev.preventDefault(), removeSelected());
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd') return (ev.preventDefault(), duplicate());
      const step = ev.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
      if (d) {
        ev.preventDefault();
        change(els.map((e) => (sel.has(e.id) ? { ...e, x: e.x + d[0]!, y: e.y + d[1]! } : e)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function pickFile(f: File) {
    if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
      try {
        const { openPdf } = await import('../files/pdf.js');
        const doc = await openPdf(await f.arrayBuffer());
        if (doc.pages === 1) return void (await applyPdfPage(doc, 1));
        setPdfPick({ doc, page: 1 });
      } catch {
        toast(t('plans.bgError'), { kind: 'error' });
      }
      return;
    }
    await sendBackground(f);
  }
  async function applyPdfPage(doc: import('../files/pdf.js').PdfDoc, page: number) {
    setBusy(true);
    try {
      const canvas = document.createElement('canvas');
      await doc.render(page, canvas, 2400 / (window.devicePixelRatio || 1));
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.88));
      doc.destroy();
      setPdfPick(null);
      if (blob) await sendBackground(blob);
    } catch {
      toast(t('plans.bgError'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function sendBackground(blob: Blob) {
    setBusy(true);
    try {
      await save();
      const d = await uploadBackground(pid, plan.id, blob);
      version.current = d.version;
      setBg(d.backgroundUrl);
      setMeta(metaOf(d));
      queryClient.setQueryData<{ items: PlanDto[]; canDraw: boolean }>(key(pid), (x) => (x ? { ...x, items: x.items.map((p) => (p.id === d.id ? d : p)) } : x));
      toast(t('plans.bgSet'), { kind: 'success' });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function clearBackground() {
    try {
      await save();
      const d = await api.post<PlanDto>(`/api/projects/${pid}/plans/${plan.id}/background/remove`, { opId: newOpId() });
      version.current = d.version;
      setBg(null);
      setMeta(metaOf(d));
    } catch (e) {
      fail(e);
    }
  }
  async function copyPlan() {
    try {
      await save();
      const d = await api.post<PlanDto>(`/api/projects/${pid}/plans/${plan.id}/copy`, { opId: newOpId(), id: newUuid() });
      await queryClient.invalidateQueries({ queryKey: key(pid) });
      toast(t('plans.copied', { title: d.title }), { kind: 'success' });
    } catch (e) {
      fail(e);
    }
  }
  async function removePlan() {
    try {
      dirty.current = false;
      await api.post(`/api/projects/${pid}/plans/${plan.id}/remove`, { opId: newOpId() });
      queryClient.setQueryData<{ items: PlanDto[]; canDraw: boolean }>(key(pid), (x) => (x ? { ...x, items: x.items.filter((p) => p.id !== plan.id) } : x));
      onBack();
    } catch (e) {
      fail(e);
    }
  }

  const view = { width: meta.width, height: meta.height, grid: meta.grid, elements: els, backgroundUrl: bg, seating };
  /** Drawing tables of the guest list – next to each other under what is already there */
  const addTables = (tables: PlanSeatingDto['tables']) => {
    const bottom = els.length ? Math.min(meta.height - 120, Math.max(...els.map((e) => e.y + e.h / 2)) + 110) : 200;
    const perRow = Math.max(1, Math.floor((meta.width - 80) / 250));
    const made = tables.map((tb, i) => {
      const kind: PlanKind = tb.shape === 'long' ? 'rect' : 'round';
      const base = newElement(kind, { x: 0, y: 0 }, els);
      const w = kind === 'rect' ? Math.max(160, Math.ceil(tb.seats / 2) * 40) : 120;
      return { ...base, x: snap(150 + (i % perRow) * 250), y: snap(Math.min(meta.height - 80, bottom + Math.floor(i / perRow) * 230)), w, h: kind === 'rect' ? 80 : 120, seats: tb.seats, label: tb.name, tableId: tb.id };
    });
    change([...els, ...made]);
    setSel(new Set(made.map((m) => m.id)));
  };
  const linkTables = (links: Map<string, string>) => change(els.map((e) => (links.has(e.id) ? { ...e, tableId: links.get(e.id)! } : e)));
  const dropGuest = (key: string, x: number, y: number) => {
    const id = document.elementFromPoint(x, y)?.closest('[data-plan-element]')?.getAttribute('data-plan-element');
    const tableId = id ? els.find((e) => e.id === id)?.tableId : undefined;
    if (tableId && seating?.tables.some((tb) => tb.id === tableId)) void guests.assign(key, tableId);
    else if (id || document.elementFromPoint(x, y)?.closest('[data-plan-canvas]')) toast(t('plans.dropOnTable'));
  };
  // Handles on the selected element: corner = size, circle above = rotation
  const overlay =
    canDraw && one ? (
      <g transform={`translate(${one.x} ${one.y}) rotate(${one.rot})`}>
        <line x1={0} y1={-one.h / 2 - 4} x2={0} y2={-one.h / 2 - 26} stroke="#ea580c" strokeWidth={1.5} style={{ pointerEvents: 'none' }} />
        <circle cx={0} cy={-one.h / 2 - 30} r={8} fill="#fff" stroke="#ea580c" strokeWidth={2} style={{ cursor: 'grab' }} onPointerDown={startHandle('rotate', one.id)} data-plan-rotate="" />
        <rect x={one.w / 2 - 2} y={one.h / 2 - 2} width={14} height={14} fill="#ea580c" style={{ cursor: 'nwse-resize' }} onPointerDown={startHandle('resize', one.id)} data-plan-resize="" />
      </g>
    ) : null;
  const event = events.find((e) => e.id === meta.eventId);
  const listed = els.map((e) => effectiveElement(e, seating?.tables)).filter((e) => e.kind !== 'wall' && (e.label || e.who || e.note || e.kind === 'marker'));

  return (
    <div className="space-y-3" data-plan-editor={plan.id}>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => void save().then(onBack)} data-plan-back="">
          <ArrowLeft className="size-4" aria-hidden /> {t('plans.back')}
        </Button>
        {canDraw ? (
          <Input value={meta.title} maxLength={200} onChange={(e) => setM({ title: e.target.value })} aria-label={t('plans.title')} className="min-w-48 flex-1 font-semibold" data-plan-title="" />
        ) : (
          <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{meta.title}</h2>
        )}
        {canDraw && (
          <span className="text-xs text-zinc-500" role="status" data-plan-status={status}>
            {t(status === 'saved' ? 'plans.saved' : 'plans.saving')}
          </span>
        )}
        <a href={`/api/projects/${pid}/plans/${plan.id}/pdf`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => void save()} data-plan-pdf="">
          <FileDown className="size-4" aria-hidden /> PDF
        </a>
        {mayShare(project) && (
          <Button variant="ghost" onClick={() => setSharing(true)} data-plan-share="">
            <Link2 className="size-4" aria-hidden /> {t('plans.share')}
          </Button>
        )}
        {canDraw && (
          <Button variant="ghost" onClick={() => void copyPlan()} data-plan-copy="">
            <Copy className="size-4" aria-hidden /> {t('plans.copy')}
          </Button>
        )}
      </div>

      {canDraw && (
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-950" role="toolbar" aria-label={t('plans.palette')} data-plan-palette="">
          {PALETTE.map((k) => {
            const Icon = KIND_ICONS[k];
            return (
              <button key={k} type="button" onClick={() => add(k)} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" data-plan-add={k}>
                <Icon className="size-4" aria-hidden /> {t(`plans.kind.${k}` as MessageKey)}
              </button>
            );
          })}
          <span className="ml-auto flex items-center gap-1">
            <button type="button" disabled={!history.current.length} onClick={undo} title={t('plans.undo')} aria-label={t('plans.undo')} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800" data-plan-undo="">
              <Undo2 className="size-4" aria-hidden />
            </button>
          </span>
        </div>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="relative max-h-[70vh] overflow-auto rounded-xl border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900" data-plan-viewport="">
            <div style={{ width: `${zoom * 100}%` }} className="min-w-full">
              <PlanCanvas
                plan={view}
                selected={sel}
                title={meta.title}
                onElementDown={onElementDown}
                onBackgroundDown={() => setSel(new Set())}
                overlay={overlay}
                svgRef={(n) => void (svgRef.current = n)}
                className="h-auto w-full"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
            <span className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-100 p-0.5 dark:bg-zinc-800">
              <button type="button" className="grid size-9 place-items-center rounded-md hover:bg-white dark:hover:bg-zinc-700" aria-label={t('plans.zoomOut')} onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.25) * 4) / 4))} data-plan-zoom-out="">
                <Minus className="size-4" aria-hidden />
              </button>
              <span className="w-12 text-center tabular-nums">{Math.round(zoom * 100)} %</span>
              <button type="button" className="grid size-9 place-items-center rounded-md hover:bg-white dark:hover:bg-zinc-700" aria-label={t('plans.zoomIn')} onClick={() => setZoom((z) => Math.min(4, z + 0.25))} data-plan-zoom-in="">
                <Plus className="size-4" aria-hidden />
              </button>
              <button type="button" className="grid size-9 place-items-center rounded-md hover:bg-white dark:hover:bg-zinc-700" aria-label={t('plans.zoomFit')} title={t('plans.zoomFit')} onClick={() => setZoom(1)}>
                <Maximize2 className="size-4" aria-hidden />
              </button>
            </span>
            <span data-plan-totals="">{[totals.tables ? t(totals.tables === 1 ? 'plans.tables1' : 'plans.tables', { n: totals.tables }) : '', totals.rows ? t(totals.rows === 1 ? 'plans.rows1' : 'plans.rows', { n: totals.rows }) : '', totals.seats ? t(totals.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: totals.seats }) : ''].filter(Boolean).join(' · ')}</span>
            {canDraw && <span className="text-xs text-zinc-500">{t('plans.keys')}</span>}
          </div>
        </div>

        <aside className="w-full shrink-0 space-y-3 rounded-xl border border-zinc-200 p-3 lg:w-80 dark:border-zinc-800" data-plan-side="">
          {canDraw && seating && <UnseatedBar guests={guests} onDrop={dropGuest} />}
          {one ? (
            <div className="space-y-3">
              {seating && (one.kind === 'round' || one.kind === 'rect') && (
                <TableGuests e={one} seating={seating} guests={guests} others={new Set([...linkedIds].filter((x) => x !== one.tableId))} canDraw={canDraw} onLink={(tableId) => patchOne(one.id, tableId ? { tableId } : { tableId: undefined })} />
              )}
              <ElementPanel key={one.id} e={one} linked={!!(seating && one.tableId && seating.tables.some((tb) => tb.id === one.tableId))} number={numbers.get(one.id)} ro={!canDraw} whoOptions={whoOptions} onChange={(p) => patchOne(one.id, p)} onDuplicate={duplicate} onRemove={removeSelected} />
            </div>
          ) : sel.size > 1 ? (
            <div className="space-y-2">
              <p className="text-sm">{t('plans.selectedN', { n: sel.size })}</p>
              {canDraw && (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={duplicate}>
                    <Copy className="size-4" aria-hidden /> {t('plans.duplicate')}
                  </Button>
                  <Button variant="ghost" className="text-red-700" onClick={removeSelected}>
                    <Trash2 className="size-4" aria-hidden /> {t('plans.removeElements')}
                  </Button>
                </div>
              )}
            </div>
          ) : canDraw ? (
            <div className="space-y-3" data-plan-settings="">
              <p className="text-xs text-zinc-500">{t('plans.sideHint')}</p>
              <div className="space-y-2">
                <p className="text-sm font-medium">{t('plans.background')}</p>
                {pdfPick ? (
                  <div className="flex flex-wrap items-end gap-2" data-plan-pdf-pages="">
                    <Field label={t('plans.pdfPage')}>
                      <Select value={pdfPick.page} onChange={(e) => setPdfPick({ ...pdfPick, page: Number(e.target.value) })} className="w-28">
                        {Array.from({ length: pdfPick.doc.pages }, (_, i) => (
                          <option key={i} value={i + 1}>
                            {i + 1}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Button busy={busy} onClick={() => void applyPdfPage(pdfPick.doc, pdfPick.page)} data-plan-pdf-use="">
                      {t('plans.pdfUse')}
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button busy={busy} onClick={() => fileRef.current?.click()} data-plan-bg-pick="">
                      <ImagePlus className="size-4" aria-hidden /> {t(bg ? 'plans.bgChange' : 'plans.bgAdd')}
                    </Button>
                    {bg && (
                      <Button variant="ghost" onClick={() => void clearBackground()} data-plan-bg-clear="">
                        {t('plans.bgRemove')}
                      </Button>
                    )}
                  </div>
                )}
                <p className="text-xs text-zinc-500">{t('plans.bgHint')}</p>
                <input ref={fileRef} type="file" className="sr-only" tabIndex={-1} aria-hidden accept="image/png,image/jpeg,image/webp,application/pdf,.pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pickFile(f); }} data-plan-bg-file="" />
              </div>
              {!bg && (
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4" checked={meta.grid} onChange={(e) => setM({ grid: e.target.checked })} data-plan-grid="" />
                  {t('plans.grid')}
                </label>
              )}
              {!bg && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label={t('plans.width')}>
                    <Input type="number" min={200} max={4000} step={50} value={meta.width} onChange={(e) => setM({ width: Math.max(200, Math.min(4000, Number(e.target.value) || 200)) })} />
                  </Field>
                  <Field label={t('plans.height')}>
                    <Input type="number" min={200} max={4000} step={50} value={meta.height} onChange={(e) => setM({ height: Math.max(200, Math.min(4000, Number(e.target.value) || 200)) })} />
                  </Field>
                </div>
              )}
              {events.length > 0 && (
                <Field label={t('plans.event')}>
                  <Select value={meta.eventId ?? ''} onChange={(e) => setM({ eventId: e.target.value || null })} data-plan-event="">
                    <option value="">{t('plans.noEvent')}</option>
                    {events.map((e) => (
                      <option key={e.id} value={e.id}>
                        {[e.title, e.startDay ? formatDate(e.startDay) : ''].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {events.length > 0 && !meta.eventId && <p className="text-xs text-zinc-500" data-plan-event-hint="">{t('plans.eventHint')}</p>}
              {meta.eventId && <GuestListSection els={els} seating={seating} guests={guests} onAddTables={addTables} onLink={linkTables} pid={pid} eventId={meta.eventId} />}
              <Field label={t('plans.notes')}>
                <textarea value={meta.notes} maxLength={5000} rows={3} onChange={(e) => setM({ notes: e.target.value })} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" data-plan-notes="" />
              </Field>
              <div className="border-t border-zinc-100 pt-3 dark:border-zinc-800">
                <Button variant="ghost" className="text-red-700" onClick={() => setRemoving(true)} data-plan-remove="">
                  <Trash2 className="size-4" aria-hidden /> {t('plans.remove')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-2 text-sm">
              {event && <p className="text-zinc-600 dark:text-zinc-400">{t('plans.forEvent', { title: event.title })}</p>}
              {meta.notes ? <p className="whitespace-pre-wrap">{meta.notes}</p> : <p className="text-zinc-500">{t('plans.readHint')}</p>}
            </div>
          )}
        </aside>
      </div>

      {listed.length > 0 && (
        <section className="space-y-2" data-plan-legend="">
          <h3 className="text-sm font-semibold">{t('plans.legend')}</h3>
          <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {listed.map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => setSel(new Set([e.id]))} className={`flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900 ${sel.has(e.id) ? 'bg-orange-50 dark:bg-orange-950/30' : ''}`} data-plan-legend-item={e.label || e.id}>
                  <span className="grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: PLAN_COLORS_CSS[e.color].stroke }}>
                    {numbers.get(e.id) ?? ''}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{e.label || t(`plans.kind.${e.kind}` as MessageKey)}</span>
                    <span className="block truncate text-xs text-zinc-500">{[t(`plans.kind.${e.kind}` as MessageKey), e.taken !== null ? t('plans.occupancy', { taken: e.taken, seats: e.seats }) : e.seats ? t(e.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: e.seats }) : '', e.table ? choicesText(e.table.choices) : '', e.who, e.note].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sharing && <ShareDialog open onClose={() => setSharing(false)} project={project} kind="plan" targetId={plan.id} title={meta.title} />}
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title={t('plans.removeTitle')} confirm={t('plans.remove')} danger onConfirm={() => void removePlan()}>
        {t('plans.removeConfirm', { title: meta.title })}
      </ConfirmDialog>
    </div>
  );
}

function ElementPanel({ e, linked, number, ro, whoOptions, onChange, onDuplicate, onRemove }: { e: PlanElement; linked: boolean; number?: number; ro: boolean; whoOptions: string[]; onChange: (p: Partial<PlanElement>) => void; onDuplicate: () => void; onRemove: () => void }) {
  // Name and seats of a table of the guest list come from the guest list
  const seated = (e.kind === 'round' || e.kind === 'rect' || e.kind === 'row') && !linked;
  if (ro)
    return (
      <div className="space-y-1 text-sm" data-plan-element-info="">
        <p className="font-semibold">{[number ? `${number}.` : '', e.label || t(`plans.kind.${e.kind}` as MessageKey)].filter(Boolean).join(' ')}</p>
        <p className="text-zinc-600 dark:text-zinc-400">{[t(`plans.kind.${e.kind}` as MessageKey), e.seats ? t(e.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: e.seats }) : ''].filter(Boolean).join(' · ')}</p>
        {e.who && <p>{t('plans.who')}: {e.who}</p>}
        {e.note && <p className="whitespace-pre-wrap">{e.note}</p>}
      </div>
    );
  return (
    <div className="space-y-3" data-plan-element-form="">
      <p className="text-sm font-medium">{t(`plans.kind.${e.kind}` as MessageKey)}{number ? ` ${number}` : ''}</p>
      {e.kind !== 'wall' && !linked && (
        <Field label={t(e.kind === 'text' ? 'plans.text' : 'plans.label')}>
          <Input value={e.label} maxLength={80} onChange={(x) => onChange({ label: x.target.value })} data-plan-label="" />
        </Field>
      )}
      {seated && (
        <Field label={t('plans.seatsLabel')}>
          <Input type="number" min={0} max={60} value={e.seats} onChange={(x) => onChange({ seats: Math.max(0, Math.min(60, Math.round(Number(x.target.value) || 0))) })} data-plan-seats="" />
        </Field>
      )}
      {e.kind !== 'wall' && e.kind !== 'text' && (
        <Field label={t('plans.who')}>
          <Input value={e.who} maxLength={120} list="plan-who" placeholder={t('plans.whoHint')} onChange={(x) => onChange({ who: x.target.value })} data-plan-who="" />
          <datalist id="plan-who">
            {whoOptions.map((w) => (
              <option key={w} value={w} />
            ))}
          </datalist>
        </Field>
      )}
      {e.kind !== 'wall' && (
        <div className="space-y-1">
          <p className="text-sm">{t('plans.color')}</p>
          <div className="flex gap-1" role="radiogroup" aria-label={t('plans.color')}>
            {PLAN_COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={e.color === c} aria-label={t(`plans.color.${c}` as MessageKey)} title={t(`plans.color.${c}` as MessageKey)} onClick={() => onChange({ color: c })} className={`grid size-9 place-items-center rounded-full border-2 ${e.color === c ? 'border-zinc-900 dark:border-zinc-100' : 'border-transparent'}`} data-plan-color={c}>
                <span className="size-6 rounded-full border" style={{ background: PLAN_COLORS_CSS[c].fill, borderColor: PLAN_COLORS_CSS[c].stroke }} />
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        <Field label={t('plans.w')}>
          <Input type="number" min={2} max={4000} value={Math.round(e.w)} onChange={(x) => { const v = Math.max(2, Math.min(4000, Number(x.target.value) || 2)); onChange(e.kind === 'round' || e.kind === 'marker' ? { w: v, h: v } : { w: v }); }} />
        </Field>
        <Field label={t('plans.h')}>
          <Input type="number" min={2} max={4000} value={Math.round(e.h)} disabled={e.kind === 'round' || e.kind === 'marker'} onChange={(x) => onChange({ h: Math.max(2, Math.min(4000, Number(x.target.value) || 2)) })} />
        </Field>
        <Field label={t('plans.rot')}>
          <Input type="number" min={-180} max={180} step={15} value={Math.round(e.rot)} onChange={(x) => onChange({ rot: Math.max(-180, Math.min(180, Number(x.target.value) || 0)) })} data-plan-rot="" />
        </Field>
      </div>
      <div className="flex gap-1">
        <Button variant="ghost" onClick={() => onChange({ rot: ((e.rot - 90 + 540) % 360) - 180 })} aria-label={t('plans.rotLeft')} title={t('plans.rotLeft')}>
          <RotateCcw className="size-4" aria-hidden />
        </Button>
        <Button variant="ghost" onClick={() => onChange({ rot: ((e.rot + 90 + 540) % 360) - 180 })} aria-label={t('plans.rotRight')} title={t('plans.rotRight')} data-plan-rot-right="">
          <RotateCw className="size-4" aria-hidden />
        </Button>
      </div>
      {e.kind !== 'wall' && (
        <Field label={t('plans.note')}>
          <textarea value={e.note} maxLength={500} rows={2} onChange={(x) => onChange({ note: x.target.value })} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" data-plan-note="" />
        </Field>
      )}
      <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
        <Button onClick={onDuplicate} data-plan-duplicate="">
          <Copy className="size-4" aria-hidden /> {t('plans.duplicate')}
        </Button>
        <Button variant="ghost" className="text-red-700" onClick={onRemove} data-plan-element-remove="">
          <Trash2 className="size-4" aria-hidden /> {t('plans.removeElement')}
        </Button>
      </div>
    </div>
  );
}
