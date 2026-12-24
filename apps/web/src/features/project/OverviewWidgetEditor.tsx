import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';
import { OVERVIEW_KIND_TOOL, OVERVIEW_MAX_CONTACTS, OVERVIEW_MAX_WIDGETS, OVERVIEW_TOOL_KINDS, type ContactDto, type FileQueryResultDto, type FolderDto, type OverviewWidget, type ProjectDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, newUuid } from '../../platform/api.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';
import { ProjectPhotoPicker } from '../admin/ProjectPhotoPicker.js';
import { Row } from '../lobby/widgets/WidgetEditor.js';
import { useDragSensors } from './TaskList.js';
import { OVERVIEW_BLOCKS } from './OverviewLayout.js';
import { overviewTitle } from './OverviewWidgets.js';
import { updateProject } from './projectActions.js';

const BLOCKS: OverviewWidget['kind'][] = ['status', 'state', 'steps', 'pinned', 'signals', 'statistics', 'journal', 'upcoming', 'activity'];
const EXTRA: OverviewWidget['kind'][] = ['tasks', 'events', 'waiting', 'news', 'quick', 'drop', 'text', 'ask', 'clock'];
const ZONE2 = ['', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Kolkata', 'Australia/Sydney', 'UTC'];

function fresh(kind: OverviewWidget['kind']): OverviewWidget {
  const base = { id: newUuid(), image: null, width: 'full' as const };
  switch (kind) {
    case 'tasks': return { ...base, kind, width: 'half', who: 'all', when: 'week', limit: 8 };
    case 'events': return { ...base, kind, width: 'half', days: 14, month: true };
    case 'news': return { ...base, kind, width: 'half', days: 7 };
    case 'clock': return { ...base, kind, width: 'third', zone2: null };
    case 'text': return { ...base, kind, width: 'third', text: '' };
    case 'waiting': case 'quick': case 'drop': return { ...base, kind, width: 'half' };
    case 'ask': return { ...base, kind };
    case 'file': return { ...base, kind, width: 'half', fileId: null };
    case 'files': return { ...base, kind, width: 'half', folderId: null, sort: 'updated', limit: 8 };
    case 'links': return { ...base, kind, width: 'third', limit: 8 };
    case 'contacts': return { ...base, kind, width: 'half', contactIds: [] };
    case 'shifts': return { ...base, kind, width: 'half', days: 14, mine: false };
    case 'intake': return { ...base, kind, width: 'half', filter: 'new', limit: 8 };
    case 'goals': return { ...base, kind, width: 'half', show: 'both' };
    case 'time': return { ...base, kind, width: 'third', period: 'week' };
    case 'team': case 'budget': case 'polls': return { ...base, kind, width: 'third' };
    default: return { ...base, kind } as OverviewWidget;
  }
}

/** ADR 0334: previous setup as starting point – “Project status” becomes project status (note, picture) and key figures */
export function legacyWidgets(project: ProjectDto): OverviewWidget[] {
  const order = project.overviewBlocks ?? [...OVERVIEW_BLOCKS];
  return order.flatMap((k): OverviewWidget[] => (k === 'state' ? [fresh('status'), fresh('state')] : BLOCKS.includes(k as OverviewWidget['kind']) ? [fresh(k as OverviewWidget['kind'])] : []));
}

export function OverviewWidgetEditor({ project, onClose }: { project: ProjectDto; onClose: () => void }) {
  const [widgets, setWidgets] = useState<OverviewWidget[]>(project.overviewWidgets ?? legacyWidgets(project));
  const [open, setOpen] = useState<string | null>(null);
  const sensors = useDragSensors();
  const patch = (id: string, p: Partial<OverviewWidget>) => setWidgets((ws) => ws.map((w) => (w.id === id ? ({ ...w, ...p } as OverviewWidget) : w)));
  const move = (i: number, by: -1 | 1) => i + by >= 0 && i + by < widgets.length && setWidgets((ws) => arrayMove(ws, i, i + by));
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    setWidgets((ws) => arrayMove(ws, ws.findIndex((x) => x.id === e.active.id), ws.findIndex((x) => x.id === e.over!.id)));
  };
  const save = (value: OverviewWidget[] | null) => {
    updateProject(project, { overviewWidgets: value }, { overviewWidgets: value });
    onClose();
  };
  const add = (k: OverviewWidget['kind']) => {
    const w = fresh(k);
    setWidgets((ws) => [...ws, w]);
    setOpen(w.id);
  };
  return (
    <Sheet open onClose={onClose} title={t('ow.edit.title')} wide>
      <div className="space-y-6 text-sm" data-ow-editor="">
        <p className="text-zinc-600 dark:text-zinc-400">{t('ow.edit.intro')}</p>
        {widgets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span>{t('lw.edit.styleAll')}</span>
            <Button type="button" variant="ghost" onClick={() => setWidgets((ws) => ws.map((w) => ({ ...w, style: 'card' })))}>{t('lw.style.card')}</Button>
            <Button type="button" variant="ghost" onClick={() => setWidgets((ws) => ws.map((w) => ({ ...w, style: 'cover' })))} data-ow-style-cover="">{t('lw.style.cover')}</Button>
          </div>
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={widgets.map((w) => w.id)} strategy={verticalListSortingStrategy}>
            <ul className="space-y-2">
              {widgets.map((w, i) => (
                <Row key={w.id} w={w} label={overviewTitle(w)} first={i === 0} last={i === widgets.length - 1} open={open === w.id} onToggle={() => setOpen((o) => (o === w.id ? null : w.id))} onMove={(by) => move(i, by)} onRemove={() => setWidgets((ws) => ws.filter((x) => x.id !== w.id))}>
                  <Settings project={project} w={w} onChange={(p) => patch(w.id, p)} />
                </Row>
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        {widgets.length < OVERVIEW_MAX_WIDGETS && (
          <div className="space-y-2">
            <p className="font-medium">{t('ow.edit.addBlocks')}</p>
            <div className="flex flex-wrap gap-2">
              {BLOCKS.filter((k) => !widgets.some((w) => w.kind === k)).map((k) => (
                <Button key={k} type="button" variant="ghost" onClick={() => add(k)} data-ow-add={k}>
                  <Plus className="size-4" aria-hidden /> {t(`ow.kind.${k}` as MessageKey)}
                </Button>
              ))}
            </div>
            <p className="font-medium">{t('ow.edit.addWidgets')}</p>
            <div className="flex flex-wrap gap-2">
              {EXTRA.map((k) => (
                <Button key={k} type="button" variant="ghost" onClick={() => add(k)} data-ow-add={k}>
                  <Plus className="size-4" aria-hidden /> {t(`ow.kind.${k}` as MessageKey)}
                </Button>
              ))}
            </div>
            <p className="font-medium">{t('ow.edit.addTools')}</p>
            <div className="flex flex-wrap gap-2">
              {OVERVIEW_TOOL_KINDS.filter((k) => !OVERVIEW_KIND_TOOL[k] || project.tools.includes(OVERVIEW_KIND_TOOL[k]!)).map((k) => (
                <Button key={k} type="button" variant="ghost" onClick={() => add(k)} data-ow-add={k}>
                  <Plus className="size-4" aria-hidden /> {t(`ow.kind.${k}` as MessageKey)}
                </Button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          {project.overviewWidgets && (
            <Button type="button" variant="ghost" onClick={() => save(null)} data-ow-reset="">{t('ow.edit.reset')}</Button>
          )}
          <Button type="button" variant="primary" onClick={() => save(widgets)} data-ow-save="">{t('lw.edit.save')}</Button>
        </div>
      </div>
    </Sheet>
  );
}

function Settings({ project, w, onChange }: { project: ProjectDto; w: OverviewWidget; onChange: (p: Partial<OverviewWidget>) => void }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('lw.edit.name')} hint={t('lw.edit.nameHint')}>
          <Input value={w.title ?? ''} maxLength={60} placeholder={overviewTitle({ ...w, title: '' })} onChange={(e) => onChange({ title: e.target.value })} />
        </Field>
        <Field label={t('lw.edit.width')}>
          <Select className="w-full" value={w.width} onChange={(e) => onChange({ width: e.target.value as OverviewWidget['width'] })} data-ow-width="">
            {(['third', 'half', 'full'] as const).map((x) => (
              <option key={x} value={x}>{t(`lw.width.${x}` as MessageKey)}</option>
            ))}
          </Select>
        </Field>
        {w.kind !== 'status' && <Field label={t('lw.edit.style')}>
          <Select className="w-full" value={w.style ?? 'card'} onChange={(e) => onChange({ style: e.target.value as 'card' | 'cover' })} data-ow-style="">
            <option value="card">{t('lw.style.card')}</option>
            <option value="cover">{t('lw.style.cover')}</option>
          </Select>
        </Field>}
        {w.kind === 'tasks' && (
          <>
            <Field label={t('lw.edit.who')}>
              <Select className="w-full" value={w.who} onChange={(e) => onChange({ who: e.target.value as 'me' | 'all' })}>
                <option value="me">{t('lw.who.me')}</option>
                <option value="all">{t('lw.who.all')}</option>
              </Select>
            </Field>
            <Field label={t('lw.edit.when')}>
              <Select className="w-full" value={w.when} onChange={(e) => onChange({ when: e.target.value as typeof w.when })}>
                {(['overdue', 'today', 'week', 'open'] as const).map((x) => (
                  <option key={x} value={x}>{t(`lw.when.${x}` as MessageKey)}</option>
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
        {(w.kind === 'events' || w.kind === 'news') && (
          <Field label={t('lw.edit.days')}>
            <Select className="w-full" value={String(w.days)} onChange={(e) => onChange({ days: Number(e.target.value) } as Partial<OverviewWidget>)}>
              {(w.kind === 'events' ? [7, 14, 30, 60] : [1, 3, 7, 14]).map((n) => (
                <option key={n} value={n}>{t('lw.edit.daysN', { n })}</option>
              ))}
            </Select>
          </Field>
        )}
        {w.kind === 'events' && (
          <label className="flex min-h-11 items-center gap-2 self-end">
            <input type="checkbox" className="size-4" checked={w.month} onChange={(e) => onChange({ month: e.target.checked })} />
            <span>{t('lw.edit.month')}</span>
          </label>
        )}
        {(w.kind === 'files' || w.kind === 'links' || w.kind === 'intake') && (
          <Field label={t('lw.edit.limit')}>
            <Select className="w-full" value={String(w.limit)} onChange={(e) => onChange({ limit: Number(e.target.value) } as Partial<OverviewWidget>)}>
              {[5, 8, 12, 20].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </Select>
          </Field>
        )}
        {w.kind === 'files' && (
          <>
            <FolderPick project={project} value={w.folderId} onChange={(folderId) => onChange({ folderId })} />
            <Field label={t('ow.edit.sort')}>
              <Select className="w-full" value={w.sort} onChange={(e) => onChange({ sort: e.target.value as 'updated' | 'name' })}>
                <option value="updated">{t('ow.edit.sortUpdated')}</option>
                <option value="name">{t('ow.edit.sortName')}</option>
              </Select>
            </Field>
          </>
        )}
        {w.kind === 'file' && <FilePick project={project} value={w.fileId} onChange={(fileId) => onChange({ fileId })} />}
        {w.kind === 'shifts' && (
          <>
            <Field label={t('lw.edit.days')}>
              <Select className="w-full" value={String(w.days)} onChange={(e) => onChange({ days: Number(e.target.value) as 7 | 14 | 30 | 60 })}>
                {[7, 14, 30, 60].map((n) => (
                  <option key={n} value={n}>{t('lw.edit.daysN', { n })}</option>
                ))}
              </Select>
            </Field>
            <label className="flex min-h-11 items-center gap-2 self-end">
              <input type="checkbox" className="size-4" checked={w.mine} onChange={(e) => onChange({ mine: e.target.checked })} />
              <span>{t('ow.edit.mineShifts')}</span>
            </label>
          </>
        )}
        {w.kind === 'intake' && (
          <Field label={t('ow.edit.intakeFilter')}>
            <Select className="w-full" value={w.filter} onChange={(e) => onChange({ filter: e.target.value as typeof w.filter })} data-ow-intake-filter="">
              {(['new', 'open', 'mine', 'all'] as const).map((x) => (
                <option key={x} value={x}>{t(`ow.intake.${x}` as MessageKey)}</option>
              ))}
            </Select>
          </Field>
        )}
        {w.kind === 'goals' && (
          <Field label={t('ow.edit.goalsShow')}>
            <Select className="w-full" value={w.show} onChange={(e) => onChange({ show: e.target.value as typeof w.show })}>
              {(['both', 'goals', 'risks'] as const).map((x) => (
                <option key={x} value={x}>{t(`ow.goals.${x}` as MessageKey)}</option>
              ))}
            </Select>
          </Field>
        )}
        {w.kind === 'time' && (
          <Field label={t('ow.edit.period')}>
            <Select className="w-full" value={w.period} onChange={(e) => onChange({ period: e.target.value as 'week' | 'month' })}>
              <option value="week">{t('pw.time.week')}</option>
              <option value="month">{t('pw.time.month')}</option>
            </Select>
          </Field>
        )}
        {w.kind === 'clock' && (
          <Field label={t('lw.edit.zone2')}>
            <Select className="w-full" value={w.zone2 ?? ''} onChange={(e) => onChange({ zone2: e.target.value || null })}>
              {ZONE2.map((z) => (
                <option key={z} value={z}>{z ? z.split('/').pop()!.replace(/_/g, ' ') : t('lw.edit.zone2None')}</option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      {w.kind === 'contacts' && <ContactPick project={project} value={w.contactIds} onChange={(contactIds) => onChange({ contactIds })} />}
      {w.kind === 'text' && (
        <Field label={t('ow.edit.text')} hint={t('ow.edit.textHint')}>
          <textarea value={w.text} maxLength={4000} rows={5} onChange={(e) => onChange({ text: e.target.value })} className="w-full rounded-lg border border-zinc-300 bg-white p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900" data-ow-text-input="" />
        </Field>
      )}
      <div className="space-y-2">
        <ProjectPhotoPicker label={t('lw.edit.image')} hint={t(w.kind === 'status' ? 'ow.edit.statusImageHint' : w.style === 'cover' ? 'lw.edit.imageHintCover' : 'lw.edit.imageHint')} value={w.image ?? null} onChange={(v) => onChange({ image: v })} upload={false} />
        {w.image && (
          <Button type="button" variant="ghost" onClick={() => onChange({ image: null })}>{t('lw.edit.noImage')}</Button>
        )}
      </div>
    </>
  );
}

/* ---------- ADR 0335: Selection for tool widgets ---------- */

function FolderPick({ project, value, onChange }: { project: ProjectDto; value: string | null; onChange: (v: string | null) => void }) {
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'folders'], queryFn: () => api.get<{ folders: FolderDto[] }>(`/api/projects/${project.id}/files`) });
  const folders = q.data?.folders ?? [];
  const path = (f: FolderDto): string => {
    const parent = f.parentId ? folders.find((x) => x.id === f.parentId) : undefined;
    return parent ? `${path(parent)} / ${f.name}` : f.name;
  };
  const list = folders.map((f) => ({ id: f.id, label: path(f) })).sort((a, b) => a.label.localeCompare(b.label));
  return (
    <Field label={t('ow.edit.folder')}>
      <Select className="w-full" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} data-ow-folder="">
        <option value="">{t('ow.edit.folderAll')}</option>
        {list.map((f) => (
          <option key={f.id} value={f.id}>{f.label}</option>
        ))}
      </Select>
    </Field>
  );
}

function FilePick({ project, value, onChange }: { project: ProjectDto; value: string | null; onChange: (v: string | null) => void }) {
  const q = useQuery({ queryKey: ['p', project.id, 'ow', 'filePick'], queryFn: () => api.get<FileQueryResultDto>(`/api/projects/${project.id}/files/query?scope=project&sort=updated&dir=desc&limit=200`) });
  return (
    <Field label={t('ow.edit.file')}>
      <Select className="w-full" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} data-ow-file="">
        <option value="">{t('ow.edit.fileNone')}</option>
        {(q.data?.files ?? []).map((f) => (
          <option key={f.id} value={f.id}>{f.name}</option>
        ))}
      </Select>
    </Field>
  );
}

function ContactPick({ project, value, onChange }: { project: ProjectDto; value: string[]; onChange: (v: string[]) => void }) {
  const q = useQuery({ queryKey: ['p', project.id, 'people', 'list', ''], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${project.id}/people`) });
  const all = q.data?.items ?? [];
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : value.length < OVERVIEW_MAX_CONTACTS ? [...value, id] : value);
  return (
    <fieldset className="space-y-1">
      <legend className="font-medium">{t('ow.edit.contacts')}</legend>
      <p className="text-sm text-zinc-500">{t('ow.edit.contactsHint', { n: OVERVIEW_MAX_CONTACTS })}</p>
      {!all.length ? (
        <p className="text-sm text-zinc-500">{t('pw.contacts.empty')}</p>
      ) : (
        <ul className="max-h-60 overflow-auto rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
          {all.map((c) => (
            <li key={c.id}>
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={value.includes(c.id)} onChange={() => toggle(c.id)} data-ow-contact={c.id} />
                <span className="min-w-0 truncate">{c.name}{c.organization ? ` · ${c.organization}` : ''}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
