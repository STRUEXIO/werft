import '../../i18n/deLazy.js';
import { TOOL_ICONS } from './toolIcons.js';
import { BrandEditor } from '../admin/BrandEditor.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Link } from '@tanstack/react-router';
import { PROJECT_KEY_PATTERN, PROJECT_PHASES, PROJECT_TOOLS, type ProjectTool } from '@werft/domain';
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS as DndCSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical, Home, CalendarDays, FolderPen, ListTodo } from 'lucide-react';
import type { ProjectSnapshotDto, ToolAudienceDto } from '@werft/contracts';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button, Input } from '../../ui/ui.js';
import { SiteEditor } from '../places/SiteEditor.js';
import { setCommentTaskReply, setDataNotice, setSite, setHome, setPhase, setProjectKey, setProjectName, setPurpose, setSchedule, setSharing, setTemplate, setTool, setToolOrder } from './projectActions.js';
import { ReplySetting, useReplyDefault } from './fromComment.js';
import { ProjectSharing } from '../share/ShareDialog.js';

import { toolLabel, type Tool } from './Overview.js';

/** Projekt-Dialoge (Werkzeuge, Einstellungen) – getrennt geladen, erst beim Öffnen (Startpaket) */

/**
 * Werkzeuge (Projektleitung) – Auftrag Projektinsel W07: drei getrennte Entscheidungen.
 * 1. Reihenfolge der zugeschalteten Werkzeuge (Griff ziehen oder „Nach oben/Nach unten“), gilt für alle,
 * 2. Startseite (markiert, nicht automatisch nach vorn),
 * 3. Zuschalten/Ausblenden – Ausblenden entfernt keine Inhalte; die Startseite wird erst nach Wahl einer anderen
 *    ausgeblendet.
 */
export function ToolsDialog({ open, onClose, snapshot }: { open: boolean; onClose: () => void; snapshot: ProjectSnapshotDto }) {
  const { project } = snapshot;
  const order = project.order;
  const off = PROJECT_TOOLS.filter((x) => !project.tools.includes(x));
  const [hiding, setHiding] = useState<ProjectTool | null>(null);
  const [adding, setAdding] = useState<ProjectTool | null>(null);
  const [said, setSaid] = useState('');
  const sensors = useSensors(
    // Same pointer rules as useDragSensors(): the generic pointer sensor collides with scrolling on phones
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length) return;
    const id = order[from]!;
    setToolOrder(project, arrayMove(order, from, to));
    setSaid(t('tools.moved', { name: toolLabel(id), pos: to + 1, n: order.length }));
    // Fokus bleibt auf derselben Schaltfläche, auch wenn die Zeile im DOM wandert
    const dir = to < from ? 'up' : 'down';
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-tool-order] [data-tool="${id}"]`);
      const btn = row?.querySelector<HTMLButtonElement>(`button[data-dir="${dir}"]:not(:disabled)`) ?? row?.querySelector<HTMLButtonElement>('button[data-dir]:not(:disabled)');
      btn?.focus();
    });
  };
  const hide = (x: ProjectTool) => (project.home === x ? setHiding(x) : setTool(project, x, false));
  return (
    <Sheet open={open} onClose={onClose} title={t('tools.title')} wide tinted>
      <p className="mb-4 text-sm text-zinc-500">{t('tools.intro')}</p>
      <DetailSection id="project-tool-order" title={t('tools.orderTitle')}>
      <p className="mb-2 text-xs text-zinc-500">{t('tools.orderHint')}</p>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={(e: DragEndEvent) => {
          if (!e.over || e.active.id === e.over.id) return;
          move(order.indexOf(e.active.id as Tool), order.indexOf(e.over.id as Tool));
        }}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ol className="space-y-1" aria-label={t('tools.orderTitle')} data-tool-order="">
            {order.map((x, i) => (
              <ToolRow key={x} id={x} index={i} count={order.length} home={project.home === x} onMove={move} onHome={() => setHome(project, x)} onHide={x === 'tasks' ? undefined : () => hide(x)}>
                {hiding !== null && hiding === x && (
                  <HomeChooser
                    choices={order.filter((y) => y !== x)}
                    onCancel={() => setHiding(null)}
                    onConfirm={(h) => {
                      setTool(project, x, false, h);
                      setHiding(null);
                    }}
                  />
                )}
              </ToolRow>
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      </DetailSection>
      {off.length > 0 && (
        <div className="mt-4"><DetailSection id="project-tool-more" title={t('tools.more')}>
          <ul className="space-y-3">
            {off.map((x) => (
              <li key={x} className="space-y-2" data-tool-off={x}>
                <div className="flex items-center gap-3">
                  <ToolIcon x={x} />
                  <span className="flex-1">
                    <span className="block font-medium">{toolLabel(x)}</span>
                    <span className="block text-xs text-zinc-500">{t(`tools.${x}.hint` as MessageKey)}</span>
                  </span>
                  {adding !== x && (
                    <Button variant="secondary" onClick={() => setAdding(x)} aria-label={t('tools.addNamed', { name: toolLabel(x) })}>
                      {t('tools.add')}
                    </Button>
                  )}
                </div>
                {adding === x && (
                  <ToolPreview
                    projectId={project.id}
                    tool={x}
                    onCancel={() => setAdding(null)}
                    onConfirm={() => {
                      setTool(project, x, true);
                      setAdding(null);
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        </DetailSection></div>
      )}
      <p className="mt-6 text-xs text-zinc-500">{t('tools.homeHint')}</p>
      <p aria-live="polite" className="sr-only">{said}</p>
    </Sheet>
  );
}

/**
 * W1 (ADR 0070): Vorschau vor dem Zuschalten – wer das Werkzeug sieht und wer nicht (Server rechnet mit derselben
 * Regel wie der Snapshot). Zuschalten erweitert nie Rechte; es zeigt nur, wem ein Reiter erscheint.
 */
function ToolPreview({ projectId, tool, onCancel, onConfirm }: { projectId: string; tool: ProjectTool; onCancel: () => void; onConfirm: () => void }) {
  const q = useQuery({ queryKey: ['p', projectId, 'tool-audience', tool], queryFn: () => api.get<ToolAudienceDto>(`/api/projects/${projectId}/tools/${tool}/audience`), staleTime: 0 });
  const d = q.data;
  const parts = d
    ? ([
        ['leads', d.sees.leads],
        ['members', d.sees.members],
        ['guests', d.sees.guests],
        ['linkGuests', d.sees.linkGuests],
      ] as const)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => t(`tools.who.${k}` as MessageKey, { n }))
    : [];
  const hiddenCount = d ? d.hidden.members + d.hidden.guests + d.hidden.linkGuests : 0;
  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-sm dark:border-zinc-700 dark:bg-zinc-800/50" data-tool-preview={tool} role="group" aria-label={t('tools.previewTitle', { name: toolLabel(tool) })}>
      {q.isPending ? (
        <p className="text-zinc-500">{t('common.loading')}</p>
      ) : q.isError || !d ? (
        <p className="text-red-700 dark:text-red-400">{(q.error as Error | null)?.message ?? t('error.generic')}</p>
      ) : (
        <>
          <p data-tool-sees="">{t('tools.sees', { who: parts.join(' · ') || t('tools.who.onlyYou') })}</p>
          {d.scoped > 0 && <p className="text-zinc-600 dark:text-zinc-400">{t('tools.scoped', { n: d.scoped })}</p>}
          {hiddenCount > 0 && (
            <p className="text-zinc-600 dark:text-zinc-400" data-tool-hidden="">
              {t('tools.hiddenFor', { who: [...d.hiddenNames, ...(d.hidden.linkGuests ? [t('tools.who.linkGuests', { n: d.hidden.linkGuests })] : [])].join(', ') })}
            </p>
          )}
          <p className="text-xs text-zinc-500">{t(`tools.audience.${d.audience}` as MessageKey)}</p>
          {d.sensitive && <p className="text-xs font-medium text-amber-800 dark:text-amber-300">{t('tools.sensitive')}</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="primary" onClick={onConfirm}>
              {t('tools.addConfirm', { name: toolLabel(tool) })}
            </Button>
            <Button variant="ghost" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function ToolRow({ id, index, count, home, onMove, onHome, onHide, children }: { id: Tool; index: number; count: number; home: boolean; onMove: (from: number, to: number) => void; onHome: () => void; onHide?: () => void; children?: React.ReactNode }) {
  const sortable = useSortable({ id });
  const style = { transform: DndCSS.Transform.toString(sortable.transform), transition: sortable.transition, opacity: sortable.isDragging ? 0.5 : undefined };
  const icon = 'grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-zinc-800';
  const name = toolLabel(id);
  return (
    <li ref={sortable.setNodeRef} style={style} data-tool={id} className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-center gap-1 pr-1">
        <button type="button" {...sortable.attributes} {...sortable.listeners} aria-label={t('tools.drag', { name })} className={`${icon} cursor-grab touch-none`}>
          <GripVertical className="size-4" aria-hidden />
        </button>
        <ToolIcon x={id} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}</span>
          {home ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-accent-text)]" data-home-mark="">
              <Home className="size-3.5" aria-hidden /> {t('tools.isHome')}
            </span>
          ) : (
            <button type="button" onClick={onHome} className="text-xs text-zinc-500 underline-offset-2 hover:underline">
              {t('tools.makeHome')}
            </button>
          )}
        </span>
        <button type="button" data-dir="up" onClick={() => onMove(index, index - 1)} disabled={index === 0} aria-label={t('tools.up', { name })} title={t('tools.up', { name })} className={icon}>
          <ArrowUp className="size-4" aria-hidden />
        </button>
        <button type="button" data-dir="down" onClick={() => onMove(index, index + 1)} disabled={index === count - 1} aria-label={t('tools.down', { name })} title={t('tools.down', { name })} className={icon}>
          <ArrowDown className="size-4" aria-hidden />
        </button>
        {onHide ? (
          <Button variant="ghost" onClick={onHide} aria-label={t('tools.hideNamed', { name })}>
            {t('tools.hide')}
          </Button>
        ) : (
          <span className="px-2 text-xs text-zinc-500">{t('tools.tasksAlways')}</span>
        )}
      </div>
      {children}
    </li>
  );
}

/** W07: Startseite ausblenden – zuerst eine andere zulässige Startseite wählen (keine defekte Projektadresse) */
function HomeChooser({ choices, onCancel, onConfirm }: { choices: Tool[]; onCancel: () => void; onConfirm: (home: Tool) => void }) {
  const [pick, setPick] = useState<Tool>(choices[0] ?? 'tasks');
  return (
    <fieldset className="m-2 mt-0 space-y-1 rounded-lg bg-amber-50 p-3 text-sm dark:bg-amber-950/40" data-home-chooser="">
      <legend className="sr-only">{t('tools.newHome')}</legend>
      <p className="mb-1">{t('tools.homeFirst')}</p>
      {choices.map((h) => (
        <label key={h} className="flex min-h-10 items-center gap-2">
          <input type="radio" name="new-home" checked={pick === h} onChange={() => setPick(h)} className="size-4 accent-[var(--color-accent)]" />
          {toolLabel(h)}
        </label>
      ))}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button onClick={() => onConfirm(pick)}>{t('tools.hideAndHome', { name: toolLabel(pick) })}</Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * Audit F09: Projekteinstellungen gegliedert – Identität (Name, Kürzel, Zweck), Planung (Phase, Zeitraum),
 * Teilen und Wiederverwendung. „Werkzeuge …“ enthält nur noch Werkzeuge und Startseite.
 */
function CommentTaskSection({ project }: { project: ProjectSnapshotDto['project'] }) {
  const d = useReplyDefault(project.id);
  return (
    <DetailSection id="project-comment-task" title={t('ctask.setting.title')} icon={ListTodo}>
      <ReplySetting value={project.commentTaskReply ?? null} inherited={d.data ? { value: d.data.inherited, origin: d.data.inheritedOrigin } : { value: false, origin: 'standard' }} onChange={(v) => setCommentTaskReply(project, v)} />
    </DetailSection>
  );
}

export function ProjectSettingsDialog({ open, onClose, snapshot }: { open: boolean; onClose: () => void; snapshot: ProjectSnapshotDto }) {
  const { project } = snapshot;
  return (
    <Sheet open={open} onClose={onClose} title={t('settings.title')} wide tinted>
      <div className="space-y-4" data-project-settings="">
      <DetailSection id="project-identity" title={t('settings.identity')} icon={FolderPen}>
        <NameField project={project} />
        <KeyField project={project} />
        <PurposeField project={project} />
        <DataNoticeField project={project} />
        <SiteField project={project} />
      </DetailSection>
      <details className="sheet-surface"><summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">{t('admin.appearance')}</summary><BrandEditor url={`/api/appearance/project/${project.id}`} projectId={project.id} /></details>
      <PhaseFields project={project} />
      {/* P20: Teilen per Link – wer darf, und alle aktiven Links */}
      <ProjectSharing project={project} onMode={(m) => setSharing(project, m)} />
      {/* ADR 0215: Vorgabe für „Im Verlauf antworten“ bei Aufgaben aus Kommentaren */}
      {project.role === 'lead' && <CommentTaskSection project={project} />}
      {/* P17/ADR 0104: als Vorlage für die ganze Arbeitsgruppe – Entwurf hier, veröffentlicht wird eine feste Fassung */}
      <TemplateRelease project={project} />
      {project.template && (
        <label className="sheet-surface flex items-start gap-3" data-template-live="">
          <input type="checkbox" checked={project.template} onChange={(e) => setTemplate(project, e.target.checked)} className="mt-1 size-4 accent-[var(--color-accent)]" />
          <span>
            <span className="block font-medium">{t('template.offer')}</span>
            <span className="block text-xs text-zinc-500">{t('tplrel.liveHint')}</span>
          </span>
        </label>
      )}
      </div>
    </Sheet>
  );
}

function NameField({ project }: { project: ProjectSnapshotDto['project'] }) {
  const [value, setValue] = useState(project.name);
  const v = value.trim();
  return (
    <form
      className="space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (v && v !== project.name) setProjectName(project, v);
      }}
    >
      <label htmlFor="project-name" className="block text-sm font-medium">
        {t('project.name')}
      </label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input id="project-name" value={value} maxLength={120} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" variant="secondary" disabled={!v || v === project.name}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function PurposeField({ project }: { project: ProjectSnapshotDto['project'] }) {
  const [value, setValue] = useState(project.purpose ?? '');
  const v = value.trim();
  return (
    <form
      className="space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        setPurpose(project, v || null);
      }}
    >
      <label htmlFor="project-purpose" className="block text-sm font-medium">
        {t('purpose.label')}
      </label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input id="project-purpose" value={value} maxLength={280} placeholder={t('purpose.placeholder')} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" variant="secondary" disabled={v === (project.purpose ?? '')}>
          {t('common.save')}
        </Button>
      </div>
      <p className="text-xs text-zinc-500">{t('purpose.hint')}</p>
    </form>
  );
}

/** ADR 0350: place of the project in the settings – also for projects without a template place */
function SiteField({ project }: { project: ProjectSnapshotDto['project'] }) {
  return (
    <div className="space-y-1" data-site-field="">
      <p className="text-sm font-medium">{t('place.settings')}</p>
      <SiteEditor key={JSON.stringify(project.site)} site={project.site} onSave={(s) => setSite(project, s)} onRemove={() => setSite(project, null)} />
    </div>
  );
}

/** ADR 0345: feste Kennzeichnung für sensible Branchen – steht oben im Projekt, für alle sichtbar */
function DataNoticeField({ project }: { project: ProjectSnapshotDto['project'] }) {
  const [value, setValue] = useState(project.dataNotice ?? '');
  const v = value.trim();
  const presets = [t('dataNotice.patients'), t('dataNotice.clients'), t('dataNotice.personal')];
  return (
    <form className="space-y-1" onSubmit={(e) => (e.preventDefault(), setDataNotice(project, v || null))} data-data-notice-field="">
      <label htmlFor="project-data-notice" className="block text-sm font-medium">
        {t('dataNotice.label')}
      </label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input id="project-data-notice" value={value} maxLength={200} placeholder={t('dataNotice.placeholder')} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" variant="secondary" disabled={v === (project.dataNotice ?? '')}>
          {t('common.save')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {presets.map((p) => (
          <button key={p} type="button" className="min-h-8 rounded-full bg-zinc-100 px-3 text-xs hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700" onClick={() => setValue(p)}>
            {p}
          </button>
        ))}
      </div>
      <p className="text-xs text-zinc-500">{t('dataNotice.hint')}</p>
    </form>
  );
}

/** P25: Kürzel der Aufgaben-Schlüssel */
function KeyField({ project }: { project: ProjectSnapshotDto['project'] }) {
  const [value, setValue] = useState(project.key);
  const v = value.trim().toUpperCase();
  const valid = PROJECT_KEY_PATTERN.test(v);
  return (
    <form
      className="mb-4 space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && v !== project.key) setProjectKey(project, v);
      }}
    >
      <label htmlFor="project-key" className="block text-sm font-medium">
        {t('key.label')}
      </label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input id="project-key" value={value} maxLength={6} onChange={(e) => setValue(e.target.value.toUpperCase())} aria-invalid={!valid || undefined} className="w-28 font-mono uppercase" />
        <Button type="submit" variant="secondary" disabled={!valid || v === project.key}>
          {t('key.save')}
        </Button>
      </div>
      <p className={`text-xs ${valid ? 'text-zinc-500' : 'text-red-700 dark:text-red-400'}`}>{valid ? t('key.hint', { example: `${v}-1` }) : t('key.invalid')}</p>
    </form>
  );
}

/** P24: Phase und geplanter Zeitraum (für Lobby und Zeitachse) */
function PhaseFields({ project }: { project: ProjectSnapshotDto['project'] }) {
  return (
    <DetailSection id="project-schedule" title={t('phase.title')} icon={CalendarDays}>
      <div role="radiogroup" aria-label={t('phase.title')} className="flex flex-wrap gap-2">
        {PROJECT_PHASES.map((ph) => (
          <label key={ph} className="flex min-h-10 items-center gap-2 pr-2 text-sm">
            <input type="radio" name="phase" checked={project.phase === ph} onChange={() => setPhase(project, ph)} className="size-4 accent-[var(--color-accent)]" />
            {t(`phase.${ph}` as MessageKey)}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">
          <span>{t('phase.start')}</span>
          <Input type="date" value={project.startDate ?? ''} onChange={(e) => setSchedule(project, e.target.value || null, project.endDate)} className="w-full" />
        </label>
        <label className="block space-y-1 text-sm">
          <span>{t('phase.end')}</span>
          <Input type="date" value={project.endDate ?? ''} min={project.startDate ?? undefined} onChange={(e) => setSchedule(project, project.startDate, e.target.value || null)} className="w-full" />
        </label>
      </div>
      {(project.startDate || project.endDate) && (
        <Button variant="ghost" onClick={() => setSchedule(project, null, null)}>
          {t('phase.clearDates')}
        </Button>
      )}
      <p className="text-xs text-zinc-500">{t('phase.hint')}</p>
    </DetailSection>
  );
}



/** ADR 0062: vor dem Anbieten als Vorlage prüfen – Personen, externe Zugänge, feste Termine, mögliche persönliche Daten */
type CheckItems = { items: { kind: string; text: string }[] };
const useTemplateCheck = (projectId: string) => useQuery({ queryKey: ['p', projectId, 'template-check'], queryFn: () => api.get<CheckItems>(`/api/projects/${projectId}/template-check`), staleTime: 0 });

/** Nachprüfung 0.111 F07: Prüfung gehört zum Veröffentlichen – beratend, aber erst sichtbar, dann veröffentlichen */
function TemplateCheck({ q }: { q: ReturnType<typeof useTemplateCheck> }) {
  if (q.isError) return <p className="text-xs text-amber-800 dark:text-amber-300" data-template-check="error">{t('tplcheck.failed')}</p>;
  if (!q.data) return <p className="text-xs text-zinc-500" data-template-check="loading">{t('tplcheck.loading')}</p>;
  return (
    <section aria-label={t('tplcheck.title')} data-template-check="ready" className="space-y-1 text-xs">
      <p className="font-medium text-zinc-600 dark:text-zinc-400">{t('tplcheck.title')}</p>
      {q.data.items.length === 0 ? (
        <p className="text-zinc-500">{t('tplcheck.ok')}</p>
      ) : (
        <ul className="space-y-0.5">
          {q.data.items.map((x) => (
            <li key={x.kind} data-check={x.kind} className={x.kind === 'personal' ? 'text-amber-800 dark:text-amber-300' : 'text-zinc-600 dark:text-zinc-400'}>
              {x.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * ADR 0104: Vorlage veröffentlichen – dieses Projekt bleibt der bearbeitbare Entwurf; „Veröffentlichen“ legt eine
 * bereinigte, unveränderliche Fassung an (ohne Personen, Zuständige, Kommentare). Neue Fassung ersetzt die alte;
 * bereits daraus angelegte Projekte bleiben unberührt.
 */
function TemplateRelease({ project }: { project: ProjectSnapshotDto['project'] }) {
  const [busy, setBusy] = useState(false);
  const check = useTemplateCheck(project.id);
  if (project.role !== 'lead') return project.templateRelease ? <p className="mt-6 text-sm">{t('tplrel.state', { n: project.templateRelease.version, date: formatDate(project.templateRelease.publishedAt) })}</p> : null;
  const rel = project.templateRelease;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.project(project.id) });
    void queryClient.invalidateQueries({ queryKey: ['ws', project.workspaceId, 'projects', 'templates'] });
  };
  async function publish() {
    setBusy(true);
    try {
      const r = await api.post<{ version: number }>(`/api/projects/${project.id}/template-release`, { opId: newOpId() });
      toast(t('tplrel.published', { n: r.version }), { kind: 'success' });
      refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function withdraw() {
    setBusy(true);
    try {
      await api.del(`/api/projects/${project.id}/template-release`, {});
      toast(t('tplrel.withdrawn'));
      refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <DetailSection id="project-template" title={t('tplrel.title')} data-template-release={rel ? String(rel.version) : 'none'}>
      <p className="text-sm">{rel ? t('tplrel.state', { n: rel.version, date: formatDate(rel.publishedAt) }) : t('tplrel.none')}</p>
      <p className="text-xs text-zinc-500">{t('tplrel.hint')}</p>
      <TemplateCheck q={check} />
      <div className="flex flex-wrap gap-2">
        <Button variant={rel ? 'secondary' : 'primary'} busy={busy} disabled={!check.data && !check.isError} onClick={() => void publish()} data-template-publish="">
          {rel ? t('tplrel.publishNext', { n: rel.version + 1 }) : t('tplrel.publish')}
        </Button>
        {rel && (
          <Button variant="ghost" disabled={busy} onClick={() => void withdraw()}>
            {t('tplrel.withdraw')}
          </Button>
        )}
      </div>
    </DetailSection>
  );
}

/** 0.200.0: Werkzeugsymbol wie in der Werkzeugleiste */
function ToolIcon({ x }: { x: Tool }) {
  const Icon = TOOL_ICONS[x];
  return <Icon className="size-5 shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden />;
}
