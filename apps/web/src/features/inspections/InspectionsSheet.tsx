import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, Check, ChevronLeft, ClipboardCheck, FileText, Minus, PenLine, Plus, Trash2, X } from 'lucide-react';
import { INSPECTION_TEMPLATES, type InspectionDto, type InspectionItemState, type InspectionParty, type InspectionSection, type InspectionTemplate, type TaskListDto } from '@werft/contracts';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';

/**
 * ADR 0339: Protokoll vor Ort – Liste, Entwurf (Punkte bewerten, Notiz, Fotos aus der Kamera), Unterschriften auf dem
 * Gerät (oder mit getipptem Namen bestätigen – ein Weg ohne Zeichnen). Der Entwurf wird lokal mitgeschrieben und
 * automatisch gespeichert; nach dem Unterschreiben ist das Protokoll unveränderlich und liegt als PDF in der Ablage.
 */
type View = { kind: 'list' } | { kind: 'edit'; id: string } | { kind: 'sign'; id: string };
const key = (pid: string) => ['p', pid, 'inspections'] as const;
type Draft = Pick<InspectionDto, 'title' | 'place' | 'date' | 'notes' | 'sections' | 'parties'>;
const draftKey = (id: string) => `insp:${id}`;
const STATES: { s: InspectionItemState; icon: typeof Check; cls: string }[] = [
  { s: 'ok', icon: Check, cls: 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' },
  { s: 'defect', icon: X, cls: 'border-orange-700 bg-orange-50 text-orange-900 dark:bg-orange-950 dark:text-orange-200' },
  { s: 'na', icon: Minus, cls: 'border-zinc-500 bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200' },
];
const localId = () => Math.random().toString(36).slice(2, 10);

export default function InspectionsSheet({ projectId, folderId, lists, canWrite, onClose, onOpenFile }: { projectId: string; folderId: string | null; lists: TaskListDto[]; canWrite: boolean; onClose: () => void; onOpenFile: (fileId: string, folderId: string | null) => void }) {
  const q = useQuery({ queryKey: key(projectId), queryFn: () => api.get<{ items: InspectionDto[] }>(`/api/projects/${projectId}/inspections`) });
  const [view, setView] = useState<View>({ kind: 'list' });
  const current = view.kind !== 'list' ? q.data?.items.find((x) => x.id === view.id) : undefined;
  const title = view.kind === 'list' ? t('insp.title') : (current?.title ?? t('insp.title'));
  return (
    <Sheet open onClose={onClose} title={title} wide>
      <div className="space-y-4" data-inspections="">
        {view.kind !== 'list' && (
          <Button variant="ghost" onClick={() => setView(view.kind === 'sign' ? { kind: 'edit', id: view.id } : { kind: 'list' })}>
            <ChevronLeft className="size-4" aria-hidden /> {t(view.kind === 'sign' ? 'insp.backToDraft' : 'insp.backToList')}
          </Button>
        )}
        {view.kind === 'list' && <List projectId={projectId} folderId={folderId} items={q.data?.items} canWrite={canWrite} onOpen={(id) => setView({ kind: 'edit', id })} onOpenFile={onOpenFile} />}
        {view.kind === 'edit' && current && <Editor key={current.id} item={current} canWrite={canWrite && current.state === 'draft'} onSign={() => setView({ kind: 'sign', id: current.id })} onOpenFile={onOpenFile} />}
        {view.kind === 'sign' && current && <Signing item={current} lists={lists} onDone={() => setView({ kind: 'edit', id: current.id })} />}
      </div>
    </Sheet>
  );
}

function Counts({ c }: { c: InspectionDto['counts'] }) {
  return (
    <span className="text-xs text-zinc-500">
      {t('insp.counts', { ok: c.ok, defect: c.defect, na: c.na, open: c.open })}
    </span>
  );
}

function List({ projectId, folderId, items, canWrite, onOpen, onOpenFile }: { projectId: string; folderId: string | null; items?: InspectionDto[]; canWrite: boolean; onOpen: (id: string) => void; onOpenFile: (fileId: string, folderId: string | null) => void }) {
  const [template, setTemplate] = useState<InspectionTemplate>('construction');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const d = await api.post<InspectionDto>(`/api/projects/${projectId}/inspections`, { opId: newOpId(), title: name.trim() || t(`insp.tpl.${template}` as MessageKey), template, folderId });
      queryClient.setQueryData<{ items: InspectionDto[] }>(key(projectId), (x) => ({ items: [d, ...(x?.items ?? [])] }));
      onOpen(d.id);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const sorted = useMemo(() => [...(items ?? [])].sort((a, b) => (a.state === b.state ? b.updatedAt.localeCompare(a.updatedAt) : a.state === 'draft' ? -1 : 1)), [items]);
  return (
    <>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('insp.intro')}</p>
      {canWrite && (
        <section className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-inspection-new="">
          <h3 className="font-semibold">{t('insp.new')}</h3>
          <label className="block text-sm">
            <span className="mb-1 block">{t('insp.template')}</span>
            <Select value={template} onChange={(e) => setTemplate(e.target.value as InspectionTemplate)} data-inspection-template="">
              {INSPECTION_TEMPLATES.map((x) => (
                <option key={x} value={x}>{t(`insp.tpl.${x}` as MessageKey)}</option>
              ))}
            </Select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block">{t('insp.name')}</span>
            <Input value={name} maxLength={200} placeholder={t(`insp.tpl.${template}` as MessageKey)} onChange={(e) => setName(e.target.value)} />
          </label>
          <p className="text-xs text-zinc-500">{t('insp.whereHint')}</p>
          <Button variant="primary" disabled={busy} onClick={() => void create()} data-inspection-create="">
            <Plus className="size-4" aria-hidden /> {t('insp.create')}
          </Button>
        </section>
      )}
      {!items ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : sorted.length ? (
        <ul className="space-y-2">
          {sorted.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-inspection={x.id} data-inspection-state={x.state}>
              <button type="button" className="min-h-11 min-w-0 flex-1 text-left" onClick={() => onOpen(x.id)}>
                <span className="block font-medium">{x.title}</span>
                <span className="block text-xs text-zinc-500">
                  {[x.date ? formatDate(x.date) : null, x.place || null, t(x.state === 'signed' ? 'insp.signed' : 'insp.draft')].filter(Boolean).join(' · ')}
                </span>
                <Counts c={x.counts} />
              </button>
              {x.fileId && (
                <Button variant="ghost" onClick={() => onOpenFile(x.fileId!, x.folderId)}>
                  <FileText className="size-4" aria-hidden /> {t('insp.openPdf')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-zinc-500">{t('insp.none')}</p>
      )}
    </>
  );
}

const pick = (d: InspectionDto): Draft => ({ title: d.title, place: d.place, date: d.date, notes: d.notes, sections: d.sections, parties: d.parties });

function Editor({ item, canWrite, onSign, onOpenFile }: { item: InspectionDto; canWrite: boolean; onSign: () => void; onOpenFile: (fileId: string, folderId: string | null) => void }) {
  const pid = item.projectId;
  const [v, setV] = useState<Draft>(() => (canWrite ? drafts.get<Draft>(draftKey(item.id)) : undefined) ?? pick(item));
  const version = useRef(item.version);
  const dirty = useRef(false);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'offline'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const save = async (next: Draft) => {
    setSaving('saving');
    const body = { title: next.title.trim() || item.title, place: next.place, notes: next.notes, sections: next.sections, parties: next.parties, ...(next.date ? { date: next.date } : {}) };
    try {
      const d = await api.patch<InspectionDto>(`/api/inspections/${item.id}`, { opId: newOpId(), expectedVersion: version.current, patch: body });
      version.current = d.version;
      dirty.current = false;
      drafts.clear(draftKey(item.id));
      queryClient.setQueryData<{ items: InspectionDto[] }>(key(pid), (x) => ({ items: (x?.items ?? []).map((y) => (y.id === d.id ? d : y)) }));
      setSaving('saved');
    } catch (e) {
      // 409: someone else saved meanwhile – keep my entries, continue from the newer version
      if (e instanceof ApiError && e.status === 409 && e.body.current) {
        version.current = (e.body.current as InspectionDto).version;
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
    timer.current = setTimeout(() => void save(next), 1200);
  };
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (dirty.current) void save(drafts.get<Draft>(draftKey(item.id)) ?? v);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setItem = (s: number, i: number, patch: Partial<InspectionSection['items'][number]>) => change({ ...v, sections: v.sections.map((sec, n) => (n === s ? { ...sec, items: sec.items.map((it, m) => (m === i ? { ...it, ...patch } : it)) } : sec)) });
  const addPhoto = async (s: number, i: number, file: File) => {
    try {
      const r = await fetch(`/api/inspections/${item.id}/photos?opId=${newOpId()}`, { method: 'POST', headers: { 'content-type': file.type || 'application/octet-stream', 'x-werft-upload': '1' }, body: file });
      const data = (await r.json()) as { id: string; width: number; height: number; message?: string };
      if (!r.ok) throw new Error(data.message ?? t('error.generic'));
      const cur = drafts.get<Draft>(draftKey(item.id)) ?? v;
      const it = cur.sections[s]!.items[i]!;
      setItem(s, i, { photos: [...it.photos, data.id] });
    } catch (e) {
      toast(e instanceof Error ? e.message : t('insp.photoOffline'), { kind: 'error' });
    }
  };
  const c = useMemo(() => {
    const x = { ok: 0, defect: 0, na: 0, open: 0 };
    for (const s of v.sections) for (const i of s.items) x[i.state ?? 'open']++;
    return x;
  }, [v.sections]);
  const ro = !canWrite;

  return (
    <div className="space-y-4" data-inspection-editor={item.id}>
      {item.state === 'signed' && (
        <Notice>
          {t('insp.isSigned', { date: item.signedAt ? formatDate(item.signedAt.slice(0, 10)) : '' })}{' '}
          {item.fileId && (
            <button type="button" className="text-[var(--color-accent-text)] underline" onClick={() => onOpenFile(item.fileId!, item.folderId)}>
              {t('insp.openPdf')}
            </button>
          )}
          {item.taskIds.length > 0 && <span> · {t('insp.tasksMade', { n: item.taskIds.length })}</span>}
        </Notice>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm sm:col-span-2">
          <span className="mb-1 block">{t('insp.name')}</span>
          <Input value={v.title} disabled={ro} maxLength={200} onChange={(e) => change({ ...v, title: e.target.value })} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t('insp.place')}</span>
          <Input value={v.place} disabled={ro} maxLength={200} onChange={(e) => change({ ...v, place: e.target.value })} data-inspection-place="" />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block">{t('insp.date')}</span>
          <Input type="date" value={v.date ?? ''} disabled={ro} onChange={(e) => change({ ...v, date: e.target.value || null })} />
        </label>
      </div>

      <section className="space-y-2">
        <h3 className="font-semibold">{t('insp.parties')}</h3>
        {v.parties.map((p, n) => (
          <div key={p.id} className="flex flex-wrap gap-2" data-inspection-party={p.id}>
            <Input className="min-w-36 flex-1" aria-label={t('insp.role')} value={p.role} disabled={ro} maxLength={60} onChange={(e) => change({ ...v, parties: v.parties.map((x, m) => (m === n ? { ...x, role: e.target.value } : x)) })} />
            <Input className="min-w-44 flex-[2]" aria-label={t('insp.partyName', { role: p.role })} placeholder={t('insp.namePlaceholder')} value={p.name} disabled={ro} maxLength={120} onChange={(e) => change({ ...v, parties: v.parties.map((x, m) => (m === n ? { ...x, name: e.target.value } : x)) })} />
            {!ro && v.parties.length > 1 && (
              <Button variant="ghost" aria-label={t('insp.removeParty', { role: p.role })} onClick={() => change({ ...v, parties: v.parties.filter((_, m) => m !== n) })}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        ))}
        {!ro && v.parties.length < 6 && (
          <Button variant="ghost" onClick={() => change({ ...v, parties: [...v.parties, { id: `p${localId()}`, role: t('insp.newRole'), name: '' }] })}>
            <Plus className="size-4" aria-hidden /> {t('insp.addParty')}
          </Button>
        )}
      </section>

      <p className="text-sm font-medium" aria-live="polite" data-inspection-counts="">
        {t('insp.counts', c)}
      </p>

      {v.sections.map((sec, s) => (
        <section key={sec.id} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-inspection-section={sec.id}>
          {ro ? <h3 className="font-semibold">{sec.title}</h3> : <Input className="font-semibold" aria-label={t('insp.sectionTitle')} value={sec.title} maxLength={120} onChange={(e) => change({ ...v, sections: v.sections.map((x, n) => (n === s ? { ...x, title: e.target.value } : x)) })} />}
          <ul className="space-y-3">
            {sec.items.map((it, i) => (
              <li key={it.id} className="space-y-2 border-t border-zinc-100 pt-2 first:border-0 first:pt-0 dark:border-zinc-800" data-inspection-item={it.id} data-state={it.state ?? 'open'}>
                <p className="break-words text-sm font-medium">{it.text}</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label={t('insp.stateOf', { text: it.text })}>
                  {STATES.map(({ s: st, icon: Icon, cls }) => (
                    <button key={st} type="button" disabled={ro} aria-pressed={it.state === st} onClick={() => setItem(s, i, { state: it.state === st ? null : st })} className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm ${it.state === st ? cls : 'border-zinc-200 dark:border-zinc-700'}`} data-set-state={st}>
                      <Icon className="size-4" aria-hidden /> {t(`insp.state.${st}` as MessageKey)}
                    </button>
                  ))}
                  {!ro && (
                    <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 px-3 text-sm dark:border-zinc-700">
                      <Camera className="size-4" aria-hidden /> {t('insp.photo')}
                      <input type="file" accept="image/*" capture="environment" className="sr-only" data-inspection-photo={it.id} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void addPhoto(s, i, f); }} />
                    </label>
                  )}
                </div>
                {(it.state === 'defect' || it.note) && (
                  <textarea className="min-h-20 w-full rounded-lg border border-zinc-300 bg-transparent p-2 text-sm dark:border-zinc-700" aria-label={t('insp.noteFor', { text: it.text })} placeholder={t('insp.notePlaceholder')} value={it.note} disabled={ro} maxLength={2000} onChange={(e) => setItem(s, i, { note: e.target.value })} data-inspection-note={it.id} />
                )}
                <div className="flex flex-wrap gap-4">
                {it.state !== 'defect' && !it.note && !ro && (
                  <button type="button" className="min-h-8 text-xs text-[var(--color-accent-text)] underline" onClick={() => setItem(s, i, { note: ' ' })}>
                    {t('insp.addNote')}
                  </button>
                )}
                {it.photos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {it.photos.map((ph) => (
                      <span key={ph} className="relative">
                        <img src={`/api/inspections/${item.id}/photos/${ph}?size=thumb`} alt={t('insp.photoOf', { text: it.text })} className="h-20 w-28 rounded-lg object-cover" loading="lazy" data-inspection-thumb="" />
                        {!ro && (
                          <button type="button" aria-label={t('insp.removePhoto')} onClick={() => setItem(s, i, { photos: it.photos.filter((x) => x !== ph) })} className="absolute -top-2 -right-2 grid size-7 place-items-center rounded-full bg-zinc-900 text-white">
                            <X className="size-3.5" aria-hidden />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                )}
                {!ro && (
                  <button type="button" className="min-h-8 text-xs text-zinc-500 underline" onClick={() => change({ ...v, sections: v.sections.map((x, n) => (n === s ? { ...x, items: x.items.filter((_, m) => m !== i) } : x)) })}>
                    {t('insp.removeItem')}
                  </button>
                )}
                </div>
              </li>
            ))}
          </ul>
          {!ro && <AddItem onAdd={(text) => change({ ...v, sections: v.sections.map((x, n) => (n === s ? { ...x, items: [...x.items, { id: `i${localId()}`, text, state: null, note: '', photos: [] }] } : x)) })} />}
        </section>
      ))}
      {!ro && (
        <Button variant="ghost" onClick={() => change({ ...v, sections: [...v.sections, { id: `s${localId()}`, title: t('insp.newSection'), items: [] }] })}>
          <Plus className="size-4" aria-hidden /> {t('insp.addSection')}
        </Button>
      )}
      <label className="block text-sm">
        <span className="mb-1 block">{t('insp.notes')}</span>
        <textarea className="min-h-20 w-full rounded-lg border border-zinc-300 bg-transparent p-2 text-sm dark:border-zinc-700" value={v.notes} disabled={ro} maxLength={4000} onChange={(e) => change({ ...v, notes: e.target.value })} />
      </label>
      {canWrite && (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-zinc-200 bg-[var(--color-surface,white)] py-3 dark:border-zinc-800 dark:bg-zinc-950">
          <span className="flex-1 text-xs text-zinc-500" aria-live="polite" data-inspection-save={saving}>
            {saving === 'saving' ? t('insp.saving') : saving === 'saved' ? t('insp.saved') : saving === 'offline' ? t('insp.offline') : ''}
          </span>
          <Button variant="primary" disabled={saving === 'saving'} onClick={async () => { clearTimeout(timer.current); if (dirty.current) await save(v); if (!dirty.current) onSign(); }} data-inspection-sign="">
            <PenLine className="size-4" aria-hidden /> {t('insp.toSign')}
          </Button>
        </div>
      )}
    </div>
  );
}

function AddItem({ onAdd }: { onAdd: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) (onAdd(text.trim()), setText('')); }}>
      <Input value={text} maxLength={300} aria-label={t('insp.newItem')} placeholder={t('insp.newItem')} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" variant="ghost" disabled={!text.trim()}>
        <Plus className="size-4" aria-hidden /> {t('insp.add')}
      </Button>
    </form>
  );
}

/** Signature pad: draw with finger, pen or mouse; or confirm with the typed name (rendered as image) */
function Pad({ party, value, onChange }: { party: InspectionParty; value: string | null; onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const strokes = useRef(0);
  useEffect(() => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(r.width * dpr);
    c.height = Math.round(r.height * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.lineWidth = 2.4;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#111';
  }, []);
  const pos = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const clear = () => {
    const c = ref.current!;
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    strokes.current = 0;
    onChange(null);
  };
  const typed = () => {
    clear();
    const c = ref.current!;
    const g = c.getContext('2d')!;
    const w = c.getBoundingClientRect().width;
    g.font = 'italic 34px "Segoe Script", "Bradley Hand", cursive';
    g.fillStyle = '#111';
    g.fillText(party.name, 16, 70, w - 32);
    strokes.current = 1;
    onChange(c.toDataURL('image/png'));
  };
  return (
    <div className="space-y-2" data-signature={party.id}>
      <canvas
        ref={ref}
        className="h-36 w-full touch-none rounded-lg border-2 border-dashed border-zinc-300 bg-white dark:border-zinc-600"
        aria-label={t('insp.padLabel', { role: party.role, name: party.name })}
        role="img"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          const g = e.currentTarget.getContext('2d')!;
          const [x, y] = pos(e);
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + 0.1, y + 0.1);
          g.stroke();
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const g = e.currentTarget.getContext('2d')!;
          const [x, y] = pos(e);
          g.lineTo(x, y);
          g.stroke();
        }}
        onPointerUp={(e) => {
          if (!drawing.current) return;
          drawing.current = false;
          strokes.current++;
          onChange(e.currentTarget.toDataURL('image/png'));
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={clear}>{t('insp.padClear')}</Button>
        <Button variant="ghost" disabled={!party.name.trim()} onClick={typed} data-signature-typed={party.id}>{t('insp.padTyped')}</Button>
        {value && <span className="self-center text-xs text-emerald-700 dark:text-emerald-300">{t('insp.padDone')}</span>}
      </div>
    </div>
  );
}

function Signing({ item, lists, onDone }: { item: InspectionDto; lists: TaskListDto[]; onDone: () => void }) {
  const [sigs, setSigs] = useState<Record<string, string | null>>({});
  const [who, setWho] = useState<Record<string, boolean>>(Object.fromEntries(item.parties.map((p) => [p.id, !!p.name.trim()])));
  const usable = lists;
  const [listId, setListId] = useState<string>(item.counts.defect ? (usable[0]?.id ?? '') : '');
  const [busy, setBusy] = useState(false);
  const chosen = item.parties.filter((p) => who[p.id]);
  const ready = chosen.length > 0 && chosen.every((p) => p.name.trim() && sigs[p.id]);
  async function finish() {
    setBusy(true);
    try {
      const d = await api.post<InspectionDto>(`/api/inspections/${item.id}/sign`, { opId: newOpId(), expectedVersion: item.version, signatures: chosen.map((p) => ({ partyId: p.id, image: sigs[p.id] })), defectListId: listId || null });
      queryClient.setQueryData<{ items: InspectionDto[] }>(key(item.projectId), (x) => ({ items: (x?.items ?? []).map((y) => (y.id === d.id ? d : y)) }));
      toast(t('insp.signedToast'));
      onDone();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4" data-inspection-signing={item.id}>
      <p className="text-sm">{t('insp.signIntro')}</p>
      <p className="text-sm font-medium">{t('insp.counts', item.counts)}</p>
      {item.counts.open > 0 && <Notice>{t('insp.openWarning', { n: item.counts.open })}</Notice>}
      {item.parties.map((p) => (
        <section key={p.id} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="size-4" checked={!!who[p.id]} onChange={(e) => setWho({ ...who, [p.id]: e.target.checked })} />
            {p.role}: {p.name || <span className="text-orange-800 dark:text-orange-300">{t('insp.nameMissing')}</span>}
          </label>
          {who[p.id] && p.name.trim() && <Pad party={p} value={sigs[p.id] ?? null} onChange={(png) => setSigs({ ...sigs, [p.id]: png })} />}
        </section>
      ))}
      {item.counts.defect > 0 && (
        <label className="block text-sm">
          <span className="mb-1 block">{t('insp.defectTasks', { n: item.counts.defect })}</span>
          <Select value={listId} onChange={(e) => setListId(e.target.value)} data-defect-list="">
            <option value="">{t('insp.noTasks')}</option>
            {usable.map((l) => (
              <option key={l.id} value={l.id}>{l.name ?? t('insp.defaultList')}</option>
            ))}
          </Select>
        </label>
      )}
      <Notice>{t('insp.sealHint')}</Notice>
      <Button variant="primary" disabled={!ready || busy} onClick={() => void finish()} data-inspection-finish="">
        <ClipboardCheck className="size-4" aria-hidden /> {t('insp.finish')}
      </Button>
    </div>
  );
}
