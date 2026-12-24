import '../../../i18n/deLazy.js';
import { useState } from 'react';
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronUp, GripVertical, Plus, Trash2 } from 'lucide-react';
import { LOBBY_MAX_WIDGETS, type LobbyLayout, type LobbyLayoutDto, type LobbyWidget, type LobbyWidgetKind } from '@werft/contracts';
import { t, type MessageKey } from '../../../i18n/index.js';
import { ApiError, newUuid } from '../../../platform/api.js';
import { useProjectCards } from '../../../platform/queries.js';
import { toast } from '../../../platform/toast.js';
import { Sheet } from '../../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../../ui/ui.js';
import { ProjectPhotoPicker } from '../../admin/ProjectPhotoPicker.js';
import { useDragSensors } from '../../project/TaskList.js';
import { widgetTitle } from './LobbyWidgets.js';
import { resetLobby, saveLobby, saveLobbyDefault } from './lobbyLayout.js';

const KINDS: LobbyWidgetKind[] = ['tasks', 'events', 'waiting', 'news', 'quick', 'note', 'health', 'ask', 'clock', 'drop'];
const ZONES = ['above', 'below'] as const;
const ZONE2 = ['', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Kolkata', 'Australia/Sydney', 'UTC'];

function fresh(kind: LobbyWidgetKind, zone: LobbyWidget['zone']): LobbyWidget {
  const base = { id: newUuid(), zone, image: null };
  if (kind === 'tasks') return { ...base, kind, width: 'half', who: 'me', when: 'week', limit: 8 };
  if (kind === 'events') return { ...base, kind, width: 'half', days: 14, month: true };
  if (kind === 'clock') return { ...base, kind, width: 'third', zone2: null };
  if (kind === 'news') return { ...base, kind, width: 'half', days: 7 };
  if (kind === 'note') return { ...base, kind, width: 'third', shared: false, text: '' };
  if (kind === 'health') return { ...base, kind, width: 'half', onlyAttention: false };
  if (kind === 'quick') return { ...base, kind, width: 'half', projectId: null };
  if (kind === 'ask') return { ...base, kind, width: 'full' };
  if (kind === 'waiting') return { ...base, kind, width: 'half' };
  return { ...base, kind, width: 'third' };
}

/**
 * ADR 0332: Widgets anordnen – zwei Bereiche (über/unter den Projekten), Reihenfolge per Ziehen oder Pfeilen, Breite,
 * Bild aus der Fotobibliothek, Einstellungen je Art. Gespeichert wird die eigene Anordnung; die Verwaltung der
 * Arbeitsgruppe kann sie als Vorgabe für alle setzen.
 */
export function WidgetEditor({ workspaceId, dto, onClose }: { workspaceId: string; dto: LobbyLayoutDto; onClose: () => void }) {
  const [layout, setLayout] = useState<LobbyLayout>(dto.layout);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sensors = useDragSensors();
  const projects = (useProjectCards(workspaceId).data?.items ?? []).filter((p) => !p.template);
  const set = (widgets: LobbyWidget[]) => setLayout((l) => ({ ...l, widgets }));
  const patch = (id: string, p: Partial<LobbyWidget>) => set(layout.widgets.map((w) => (w.id === id ? ({ ...w, ...p } as LobbyWidget) : w)));
  const ordered = (zone: LobbyWidget['zone']) => layout.widgets.filter((w) => w.zone === zone);
  const reorder = (zone: LobbyWidget['zone'], list: LobbyWidget[]) => set(ZONES.flatMap((z) => (z === zone ? list : ordered(z))));
  const move = (w: LobbyWidget, by: -1 | 1) => {
    const list = ordered(w.zone);
    const i = list.findIndex((x) => x.id === w.id);
    if (i + by < 0 || i + by >= list.length) return;
    reorder(w.zone, arrayMove(list, i, i + by));
  };
  const onDragEnd = (zone: LobbyWidget['zone']) => (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const list = ordered(zone);
    reorder(zone, arrayMove(list, list.findIndex((x) => x.id === e.active.id), list.findIndex((x) => x.id === e.over!.id)));
  };
  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast(ok, { kind: 'success' });
      onClose();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
      setBusy(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={t('lw.edit.title')} wide>
      <div className="space-y-6 text-sm" data-lw-editor="">
        <p className="text-zinc-600 dark:text-zinc-400">{t('lw.edit.intro')}</p>
        {dto.source === 'workspace' && <Notice>{t('lw.edit.fromDefault')}</Notice>}
        <label className={`flex min-h-11 items-center gap-2 ${dto.ai ? '' : 'text-zinc-400'}`}>
          <input type="checkbox" className="size-4" checked={layout.aiGreeting && dto.ai} disabled={!dto.ai} onChange={(e) => setLayout((l) => ({ ...l, aiGreeting: e.target.checked }))} data-lw-ai-greeting="" />
          <span>{t('lw.edit.aiGreeting')}</span>
        </label>
        <p className="-mt-4 text-xs text-zinc-500">{t(dto.ai ? 'lw.edit.aiGreetingHint' : 'lw.edit.aiGreetingOff')}</p>
        {layout.widgets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" data-lw-style-all="">
            <span>{t('lw.edit.styleAll')}</span>
            <Button type="button" variant="ghost" onClick={() => set(layout.widgets.map((w) => ({ ...w, style: 'card' })))} data-lw-style-all-card="">{t('lw.style.card')}</Button>
            <Button type="button" variant="ghost" onClick={() => set(layout.widgets.map((w) => ({ ...w, style: 'cover' })))} data-lw-style-all-cover="">{t('lw.style.cover')}</Button>
          </div>
        )}
        {ZONES.map((zone) => (
          <section key={zone} className="space-y-2" data-lw-edit-zone={zone}>
            <h3 className="font-medium">{t(`lw.zone.${zone}` as MessageKey)}</h3>
            {!ordered(zone).length && <p className="text-xs text-zinc-500">{t('lw.edit.empty')}</p>}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd(zone)}>
              <SortableContext items={ordered(zone).map((w) => w.id)} strategy={verticalListSortingStrategy}>
                <ul className="space-y-2">
                  {ordered(zone).map((w, i, list) => (
                    <Row key={w.id} w={w} first={i === 0} last={i === list.length - 1} open={open === w.id} onToggle={() => setOpen((o) => (o === w.id ? null : w.id))} onMove={(by) => move(w, by)} onZone={() => patch(w.id, { zone: zone === 'above' ? 'below' : 'above' })} onRemove={() => set(layout.widgets.filter((x) => x.id !== w.id))}>
                      <Settings w={w} projects={projects} onChange={(p) => patch(w.id, p)} />
                    </Row>
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
            {layout.widgets.length < LOBBY_MAX_WIDGETS && (
              <div className="flex flex-wrap gap-2">
                {KINDS.map((k) => (
                  <Button
                    key={k}
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      const w = fresh(k, zone);
                      set([...layout.widgets, w]);
                      setOpen(w.id);
                    }}
                    data-lw-add={`${zone}:${k}`}
                  >
                    <Plus className="size-4" aria-hidden /> {t(`lw.kind.${k}` as MessageKey)}
                  </Button>
                ))}
              </div>
            )}
          </section>
        ))}
        <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          {dto.source === 'own' && (
            <Button type="button" variant="ghost" busy={busy} onClick={() => void run(() => resetLobby(workspaceId), t('lw.edit.resetDone'))} data-lw-reset="">
              {t(dto.hasDefault ? 'lw.edit.resetDefault' : 'lw.edit.resetEmpty')}
            </Button>
          )}
          {dto.canSetDefault && (
            <>
              {dto.hasDefault && (
                <Button type="button" variant="ghost" busy={busy} onClick={() => void run(() => saveLobbyDefault(workspaceId, null), t('lw.edit.defaultRemoved'))} data-lw-default-off="">
                  {t('lw.edit.defaultRemove')}
                </Button>
              )}
              <Button type="button" busy={busy} onClick={() => void run(() => saveLobbyDefault(workspaceId, layout), t('lw.edit.defaultSaved'))} data-lw-default="">
                {t('lw.edit.defaultSave')}
              </Button>
            </>
          )}
          <Button type="button" variant="primary" busy={busy} onClick={() => void run(() => saveLobby(workspaceId, layout), t('lw.edit.saved'))} data-lw-save="">
            {t('lw.edit.save')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export function Row({ w, label, first, last, open, onToggle, onMove, onZone, onRemove, children }: { w: { id: string; kind: string; width: LobbyWidget['width']; zone?: LobbyWidget['zone'] }; label?: string; first: boolean; last: boolean; open: boolean; onToggle: () => void; onMove: (by: -1 | 1) => void; onZone?: () => void; onRemove: () => void; children: React.ReactNode }) {
  const s = useSortable({ id: w.id });
  return (
    <li ref={s.setNodeRef} style={{ transform: CSS.Transform.toString(s.transform), transition: s.transition }} className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900" data-lw-row={w.kind}>
      <div className="flex flex-wrap items-center gap-1 p-2">
        <button type="button" className="flex size-11 cursor-grab items-center justify-center text-zinc-400" aria-label={t('lw.edit.drag')} {...s.attributes} {...s.listeners}>
          <GripVertical className="size-4" aria-hidden />
        </button>
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left" data-lw-open="">
          <span className="truncate font-medium">{label ?? widgetTitle(w as LobbyWidget)}</span>
          <span className="shrink-0 text-xs text-zinc-500">{t(`lw.width.${w.width}` as MessageKey)}</span>
          {open ? <ChevronUp className="size-4 shrink-0" aria-hidden /> : <ChevronDown className="size-4 shrink-0" aria-hidden />}
        </button>
        <button type="button" disabled={first} onClick={() => onMove(-1)} className="flex size-11 items-center justify-center disabled:opacity-30" aria-label={t('lw.edit.up')}>
          <ArrowUp className="size-4" aria-hidden />
        </button>
        <button type="button" disabled={last} onClick={() => onMove(1)} className="flex size-11 items-center justify-center disabled:opacity-30" aria-label={t('lw.edit.down')}>
          <ArrowDown className="size-4" aria-hidden />
        </button>
        {onZone && (
          <button type="button" onClick={onZone} className="flex size-11 items-center justify-center" aria-label={t(w.zone === 'above' ? 'lw.edit.toBelow' : 'lw.edit.toAbove')} title={t(w.zone === 'above' ? 'lw.edit.toBelow' : 'lw.edit.toAbove')} data-lw-zone-switch="">
            <ArrowUpDown className="size-4" aria-hidden />
          </button>
        )}
        <button type="button" onClick={onRemove} className="flex size-11 items-center justify-center text-red-700 dark:text-red-400" aria-label={t('lw.edit.remove')}>
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
      {open && <div className="space-y-4 border-t border-zinc-200 p-4 dark:border-zinc-800">{children}</div>}
    </li>
  );
}

function Settings({ w, projects, onChange }: { w: LobbyWidget; projects: { id: string; name: string }[]; onChange: (p: Partial<LobbyWidget>) => void }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('lw.edit.name')} hint={t('lw.edit.nameHint')}>
          <Input value={w.title ?? ''} maxLength={60} placeholder={widgetTitle({ ...w, title: '' })} onChange={(e) => onChange({ title: e.target.value })} data-lw-title="" />
        </Field>
        <Field label={t('lw.edit.width')}>
          <Select className="w-full" value={w.width} onChange={(e) => onChange({ width: e.target.value as LobbyWidget['width'] })} data-lw-width="">
            {(['third', 'half', 'full'] as const).map((x) => (
              <option key={x} value={x}>{t(`lw.width.${x}` as MessageKey)}</option>
            ))}
          </Select>
        </Field>
        <Field label={t('lw.edit.style')}>
          <Select className="w-full" value={w.style ?? 'card'} onChange={(e) => onChange({ style: e.target.value as 'card' | 'cover' })} data-lw-style="">
            <option value="card">{t('lw.style.card')}</option>
            <option value="cover">{t('lw.style.cover')}</option>
          </Select>
        </Field>
        {w.kind === 'tasks' && (
          <>
            <Field label={t('lw.edit.who')}>
              <Select className="w-full" value={w.who} onChange={(e) => onChange({ who: e.target.value as 'me' | 'all' })} data-lw-who="">
                <option value="me">{t('lw.who.me')}</option>
                <option value="all">{t('lw.who.all')}</option>
              </Select>
            </Field>
            <Field label={t('lw.edit.when')}>
              <Select className="w-full" value={w.when} onChange={(e) => onChange({ when: e.target.value as typeof w.when })} data-lw-when="">
                {(['overdue', 'today', 'week', 'open'] as const).map((x) => (
                  <option key={x} value={x}>{t(`lw.when.${x}` as MessageKey)}</option>
                ))}
              </Select>
            </Field>
            <Field label={t('lw.edit.project')}>
              <Select className="w-full" value={w.projectId ?? ''} onChange={(e) => onChange({ projectId: e.target.value || null })}>
                <option value="">{t('lw.edit.allProjects')}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </Field>
            <Field label={t('lw.edit.limit')}>
              <Select className="w-full" value={String(w.limit)} onChange={(e) => onChange({ limit: Number(e.target.value) })}>
                {[5, 8, 12, 20].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </Select>
            </Field>
          </>
        )}
        {w.kind === 'events' && (
          <>
            <Field label={t('lw.edit.days')}>
              <Select className="w-full" value={String(w.days)} onChange={(e) => onChange({ days: Number(e.target.value) as 7 | 14 | 30 | 60 })}>
                {[7, 14, 30, 60].map((n) => (
                  <option key={n} value={n}>{t('lw.edit.daysN', { n })}</option>
                ))}
              </Select>
            </Field>
            <label className="flex min-h-11 items-center gap-2 self-end">
              <input type="checkbox" className="size-4" checked={w.month} onChange={(e) => onChange({ month: e.target.checked })} />
              <span>{t('lw.edit.month')}</span>
            </label>
          </>
        )}
        {w.kind === 'news' && (
          <Field label={t('lw.edit.days')}>
            <Select className="w-full" value={String(w.days)} onChange={(e) => onChange({ days: Number(e.target.value) as 1 | 3 | 7 | 14 })}>
              {[1, 3, 7, 14].map((n) => (
                <option key={n} value={n}>{t('lw.edit.daysN', { n })}</option>
              ))}
            </Select>
          </Field>
        )}
        {w.kind === 'note' && (
          <Field label={t('lw.edit.noteKind')}>
            <Select className="w-full" value={w.shared ? 'shared' : 'own'} onChange={(e) => onChange({ shared: e.target.value === 'shared' })} data-lw-note-kind="">
              <option value="own">{t('lw.edit.noteOwn')}</option>
              <option value="shared">{t('lw.edit.noteShared')}</option>
            </Select>
          </Field>
        )}
        {w.kind === 'health' && (
          <label className="flex min-h-11 items-center gap-2 self-end">
            <input type="checkbox" className="size-4" checked={w.onlyAttention} onChange={(e) => onChange({ onlyAttention: e.target.checked })} />
            <span>{t('lw.edit.onlyAttention')}</span>
          </label>
        )}
        {w.kind === 'quick' && (
          <Field label={t('lw.edit.quickProject')}>
            <Select className="w-full" value={w.projectId ?? ''} onChange={(e) => onChange({ projectId: e.target.value || null })}>
              <option value="">{t('lw.edit.quickFirst')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
        )}
        {w.kind === 'clock' && (
          <Field label={t('lw.edit.zone2')}>
            <Select className="w-full" value={w.zone2 ?? ''} onChange={(e) => onChange({ zone2: e.target.value || null })} data-lw-zone2="">
              {ZONE2.map((z) => (
                <option key={z} value={z}>{z ? z.split('/').pop()!.replace(/_/g, ' ') : t('lw.edit.zone2None')}</option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <div className="space-y-2">
        <ProjectPhotoPicker label={t('lw.edit.image')} hint={t(w.style === 'cover' ? 'lw.edit.imageHintCover' : 'lw.edit.imageHint')} value={w.image ?? null} onChange={(v) => onChange({ image: v })} upload={false} />
        {w.image && (
          <Button type="button" variant="ghost" onClick={() => onChange({ image: null })}>
            {t('lw.edit.noImage')}
          </Button>
        )}
      </div>
    </>
  );
}
