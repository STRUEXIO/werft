import '../../i18n/deLazy.js';
import { AreaDropFrame } from './TaskAreaDrop.js';
import { createPrivateArea, dissolveArea, removeAreaMember, setAreaMember } from './areaCommands.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { lazy, Suspense } from 'react';
import { ArrowDownUp, Check, ChevronDown, ChevronRight, EyeOff, Folder, FolderTree, Layers, ListTree, Lock, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, Settings2, UserCheck, UserLock, Users } from 'lucide-react';
import { AREA_MAX_DEPTH, type AreaDto, type AreaRole, type ProjectSnapshotDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.js';
import { Sheet } from '../../ui/Sheet.js';
import { useTip } from '../../ui/Tip.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { Avatar } from '../project/Pickers.js';
import {
  areaPicker,
  canManageArea,
  depthOf,
  isPrivateArea,
  ownPrivateArea,
  setAreaBarCollapsed,
  chooseArea,
  setAreaSubInclude,
  useAreaSubInclude,
  subtreeOf,
  teamOnly,
  useAreaBarCollapsed,
  useAreaPicker,
  type AreaFilter,
} from './areaActions.js';
import { nameOr } from '../../platform/names.js';
import { SymbolIcon } from '../../ui/SymbolIcon.js';
import { sidebarTree } from './areaOrder.js';
import { updateProject } from '../project/projectActions.js';
import { toast } from '../../platform/toast.js';
const AreaOrderSheet = lazy(() => import('./AreaOrderSheet.js').then(m => ({ default: m.AreaOrderSheet })));

// 0.151/0.152: Dialoge der Bereiche getrennt geladen (Startpaket F13); die Leiste selbst bleibt sofort da
const loadDialogs = () => import('./AreaDialogs.js');
export const CreateArea = lazy(() => loadDialogs().then((m) => ({ default: m.CreateArea })));
const AreaSettings = lazy(() => loadDialogs().then((m) => ({ default: m.AreaSettings })));
const MoveArea = lazy(() => loadDialogs().then((m) => ({ default: m.MoveArea })));
export const AreaPickerSheet = lazy(() => loadDialogs().then((m) => ({ default: m.AreaPickerSheet })));

/** Farben für Bereiche (Punkt in der Leiste); alle mit gutem Kontrast auf Hell und Dunkel */
export const AREA_COLORS = ['#2563eb', '#059669', '#d97706', '#dc2626', '#7c3aed', '#db2777', '#0891b2', '#65a30d'];

/** Bereiche in Baumreihenfolge mit Tiefe */
export function areaTree(areas: AreaDto[]): { area: AreaDto; depth: number }[] {
  const out: { area: AreaDto; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const a of areas.filter((x) => x.parentId === parentId).sort((x, y) => (x.position < y.position ? -1 : 1))) {
      out.push({ area: a, depth });
      walk(a.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** „Meine Bereiche“ als eigene Gruppe erst ab so vielen Bereichen – vorher genügt die Markierung (Audit F15) */
export const MINE_GROUP_FROM = 6;

const dot = (color: string | null) => <span className="size-2.5 shrink-0 rounded-full" style={{ background: color ?? '#a1a1aa' }} aria-hidden />;

/**
 * Bereichsleiste (Paket P14). Ohne Bereiche nicht da (nichts Leeres); mit Bereichen links (am Handy eine Auswahl
 * oben): „Ganzes Projekt“, „Meine Bereiche“, alle Bereiche als Baum, „Allgemein“. Die Wahl gilt für alle Werkzeuge.
 */
export function AreaBar({ snapshot, areas, filter, meId, canEdit = false }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; filter: AreaFilter; meId: string; canEdit?: boolean }) {
  const pid = snapshot.project.id;
  const isLead = snapshot.project.role === 'lead';
  // ADR 0210: „Für mich“ anlegen – wer bearbeiten darf und noch keinen eigenen privaten Bereich hat
  const offerPrivate = canEdit && !ownPrivateArea(areas, meId);
  const addPrivate = () => choose(createPrivateArea(pid, areas, meId));
  const tree = useMemo(() => areaTree(areas), [areas]);
  const sidebar = useMemo(() => sidebarTree(areas, snapshot.project.generalAreaPosition).filter(e => e.area || !snapshot.project.generalAreaHidden), [areas, snapshot.project.generalAreaPosition, snapshot.project.generalAreaHidden]);
  const [sorting, setSorting] = useState(false);
  // ADR 0210/0244: der eigene private Bereich zählt als „meiner“ (er hat keine Mitgliederliste)
  const mine = tree.filter((x) => x.area.members.some((m) => m.userId === meId) || (x.area.visibility === 'private' && x.area.ownerId === meId));
  // Wenige Bereiche: eine einzige Liste, Mitgliedschaft als Merkmal. Viele: „Meine Bereiche“ spart Suchen – aber nur,
  // wenn es eine echte Auswahl ist (höchstens die Hälfte); sonst wiederholt die Gruppe nur den Baum (0.237.2)
  const mineGroup = mine.length > 0 && tree.length >= MINE_GROUP_FROM && mine.length * 2 <= tree.length;
  const parentName = (a: AreaDto) => (a.parentId ? areas.find((x) => x.id === a.parentId)?.name : undefined);
  const collapsed = useAreaBarCollapsed();
  const includeSub = useAreaSubInclude(pid);
  const hasSub = areas.some((a) => a.parentId);
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null);
  const [settings, setSettings] = useState<string | null>(null);
  const [moving, setMoving] = useState<AreaDto | null>(null);
  const [dissolving, setDissolving] = useState<AreaDto | null>(null);
  const choose = (v: AreaFilter) => chooseArea(pid, v);
  // 0.291 (ADR 0297): areas with sub-areas can be folded like the page tree; remembered per project in this browser
  const foldKey = `werft:area-folded:${pid}`;
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(foldKey) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggleFold = (id: string) =>
    setFolded((f) => {
      const n = new Set(f);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      try {
        localStorage.setItem(foldKey, JSON.stringify([...n]));
      } catch {
        /* storage unavailable */
      }
      return n;
    });
  const kidsOf = (id: string) => areas.some((x) => x.parentId === id);
  // the chosen area stays visible: its folded ancestors open
  useEffect(() => {
    let cur = areas.find((x) => x.id === filter)?.parentId ?? null;
    const open: string[] = [];
    while (cur) {
      if (folded.has(cur)) open.push(cur);
      cur = areas.find((x) => x.id === cur)?.parentId ?? null;
    }
    if (open.length) open.forEach(toggleFold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);
  const hiddenByFold = (a: AreaDto | null | undefined) => {
    let cur = a?.parentId ?? null;
    while (cur) {
      if (folded.has(cur)) return true;
      cur = areas.find((x) => x.id === cur)?.parentId ?? null;
    }
    return false;
  };
  // W06: Öffnen und Schließen mit gleicher Trefferfläche (44 px), Fokusrahmen innen – wird nicht abgeschnitten
  const toggleCls = 'grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 outline-none hover:bg-zinc-100 hover:text-zinc-800 focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-inset dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100';

  const item = (v: AreaFilter, label: string, opts: { depth?: number; color?: string | null; area?: AreaDto; icon?: React.ReactNode; fold?: boolean } = {}) => {
    const a = opts.area;
    const manage = a && canManageArea(areas, a.id, meId, isLead);
    return (
      <li key={`${v}-${opts.depth ?? 'x'}-${label}`} className="group">
        <AreaDropFrame areaId={v === 'alle' || a?.version === 0 ? undefined : v === 'allgemein' ? null : v} className={`relative flex min-h-10 items-center gap-1 rounded-lg pr-1 ${filter === v ? 'bg-zinc-200 dark:bg-zinc-800' : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'}`} style={{ paddingLeft: (opts.fold ? 2 : 8) + (opts.depth ?? 0) * 14 }}>
          {opts.fold && (a && kidsOf(a.id) ? (
            <button type="button" onClick={() => toggleFold(a.id)} aria-expanded={!folded.has(a.id)} aria-label={t(folded.has(a.id) ? 'areas.expandOne' : 'areas.collapseOne', { name: a.name })} data-area-fold={a.id} className="grid size-6 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 pointer-coarse:size-9 dark:hover:bg-zinc-700 dark:hover:text-zinc-200">
              {folded.has(a.id) ? <ChevronRight className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
            </button>
          ) : <span className="size-6 shrink-0 pointer-coarse:size-9" aria-hidden />)}
          <AreaName label={label} active={filter === v} pending={a?.version === 0} onChoose={() => choose(v)}
            icon={opts.icon ?? (a?.icon ? <span style={{color:a.color ?? undefined}}><SymbolIcon name={a.icon} /></span> : dot(opts.color ?? null))}
            lock={a?.visibility === 'team' ? 'team' : a?.visibility === 'private' ? 'private' : null} />
          {/* Audit F15: Mitgliedschaft als Merkmal statt eigener Liste (außerhalb des Knopfs – Name bleibt der Bereich) */}
          {a && !mineGroup && a.members.some((m) => m.userId === meId) && <UserCheck className="size-3.5 shrink-0 text-zinc-400" aria-label={t('areas.memberMark')} role="img" />}
          {v === 'allgemein' && isLead && (
            <RowActions active={filter === v}><Menu small label={t('areas.menu', { name: label })} trigger={<MoreHorizontal className="size-4 text-zinc-400" aria-hidden />}>
              <MenuItem onSelect={() => {
                if (filter === 'allgemein') choose('alle');
                updateProject(snapshot.project, { generalAreaHidden: true }, { generalAreaHidden: true });
                toast(t('areas.generalHidden'));
              }}><EyeOff className="size-4" aria-hidden />{t('areas.hideGeneral')}</MenuItem>
            </Menu></RowActions>
          )}
          {a && a.version > 0 && (
            <RowActions active={filter === v}><Menu small label={t('areas.menu', { name: a.name })} trigger={<MoreHorizontal className="size-4 text-zinc-400" aria-hidden />}>
              {() => a.visibility === 'private' ? (
                <>
                  {/* ADR 0210: privat – kein Team, keine Unterbereiche, kein Verschieben */}
                  <MenuItem onSelect={() => setTimeout(() => setSettings(a.id), 0)}>
                    <Settings2 className="size-4" aria-hidden /> {t('areas.private.settings')}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem danger onSelect={() => setTimeout(() => setDissolving(a), 0)}>
                    {t('areas.dissolve')}
                  </MenuItem>
                </>
              ) : (
                <>
                  <MenuItem onSelect={() => setTimeout(() => setSettings(a.id), 0)}>
                    <Users className="size-4" aria-hidden /> {manage ? t('areas.settings') : t('areas.team')}
                  </MenuItem>
                  {manage && depthOf(areas, a.id) < AREA_MAX_DEPTH && <MenuItem onSelect={() => setTimeout(() => setCreating({ parentId: a.id }), 0)}>{t('areas.addSub')}</MenuItem>}
                  {manage && <MenuItem onSelect={() => setTimeout(() => setMoving(a), 0)}>{t('areas.move')}</MenuItem>}
                  {a.members.some((m) => m.userId === meId) ? (
                    <MenuItem onSelect={() => removeAreaMember(a, meId)}>{t('areas.leave')}</MenuItem>
                  ) : (
                    manage && <MenuItem onSelect={() => setAreaMember(a, meId, 'member')}>{t('areas.join')}</MenuItem>
                  )}
                  {manage && (
                    <>
                      <MenuSeparator />
                      <MenuItem danger onSelect={() => setTimeout(() => setDissolving(a), 0)}>
                        {t('areas.dissolve')}
                      </MenuItem>
                    </>
                  )}
                </>
              )}
            </Menu></RowActions>
          )}
        </AreaDropFrame>
      </li>
    );
  };

  const settingsArea = settings ? areas.find((a) => a.id === settings) : null;
  return (
    <>
      {/* Handy: Auswahl oben */}
      <div className="mb-3 flex items-center gap-2 lg:hidden">
        <Layers className="size-4 shrink-0 text-zinc-500" aria-hidden />
        <Select value={filter} onChange={(e) => choose(e.target.value)} aria-label={t('areas.choose')} className="min-w-0 flex-1">
          <option value="alle">{t('areas.all')}</option>
          {sidebar.map(({ id, area, depth }) => (
            <option key={id} value={id}>
              {' '.repeat(depth)}
              {area?.name ?? t('areas.general')}
            </option>
          ))}
        </Select>
        {hasSub && <SubToggle pid={pid} on={includeSub} className={toggleCls} />}
        {isLead && <button type="button" className={toggleCls} aria-label={t('areas.sort')} title={t('areas.sort')} onClick={() => setSorting(true)}><ArrowDownUp className="size-4" aria-hidden /></button>}
        {isLead && (
          <Button variant="ghost" aria-label={t('areas.add')} title={t('areas.add')} onClick={() => setCreating({ parentId: null })}>
            <Plus className="size-4" aria-hidden />
          </Button>
        )}
        {offerPrivate && (
          <Button variant="ghost" aria-label={t('areas.private.add')} title={t('areas.private.add')} onClick={addPrivate} data-area-private-add="">
            <UserLock className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      {/* Desktop: schmale Leiste links */}
      {collapsed ? (
        // W06: 44-px-Symbolschaltflächen, 4 px Innenabstand, 1 px Rahmen → 54 px; Rasterspalte 3.5rem (ProjectPage)
        <nav aria-label={t('areas.nav')} data-area-collapsed="" data-tip-edge="" className="area-sidebar hidden w-14 self-start rounded-xl border border-zinc-200 bg-white p-1 lg:block dark:border-zinc-800 dark:bg-zinc-900/60">
          <button type="button" onClick={() => setAreaBarCollapsed(false)} aria-label={t('areas.expand')} title={t('areas.expand')} className={toggleCls}>
            <PanelLeftOpen className="size-5" aria-hidden />
          </button>
          {filter !== 'alle' && (() => {
            const area = areas.find((x) => x.id === filter);
            const name = filter === 'allgemein' ? t('areas.general') : (area?.name ?? '');
            return <ActiveArea name={name} color={area?.color ?? null} icon={area?.icon} className={`${toggleCls} mt-1`} />;
          })()}
        </nav>
      ) : (
      <nav aria-label={t('areas.nav')} data-tip-edge="" className="area-sidebar hidden self-start rounded-xl border border-zinc-200 bg-white p-2 lg:block dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="flex items-center border-b border-zinc-200 pb-2 dark:border-zinc-700">
          <ul className="min-w-0 flex-1 space-y-0.5">
            {item('alle', t('areas.all'), { icon: <FolderTree className="size-4 text-zinc-500" aria-hidden /> })}
          </ul>
          <button type="button" onClick={() => setAreaBarCollapsed(true)} aria-label={t('areas.collapse')} title={t('areas.collapse')} className={toggleCls}>
            <PanelLeftClose className="size-5" aria-hidden />
          </button>
        </div>
        {mineGroup && (
          <>
            <p className="mt-3 mb-1 px-2 text-xs font-medium text-zinc-500">{t('areas.mine')}</p>
            {/* flach, Unterbereiche mit ihrem Oberbereich benannt („Sitzungen › 2026“) – gleiche Namen bleiben unterscheidbar */}
            <ul className="space-y-0.5">{mine.map(({ area }) => item(area.id, parentName(area) ? `${parentName(area)} › ${area.name}` : area.name, { color: area.color, area }))}</ul>
          </>
        )}
        <div className="mt-2 mb-1 flex items-center border-b border-zinc-100 pl-2 dark:border-zinc-800">
          <p className="flex-1 text-xs font-semibold text-zinc-500">{t('areas.title')}</p>
          {hasSub && <SubToggle pid={pid} on={includeSub} className={toggleCls} />}
          {isLead && <button type="button" className={toggleCls} aria-label={t('areas.sort')} title={t('areas.sort')} onClick={() => setSorting(true)}><ArrowDownUp className="size-4" aria-hidden /></button>}
        </div>
        <ul className="space-y-0.5">
          {sidebar.filter(({ area }) => !hiddenByFold(area)).map(({ id, area, depth }) => item(id, area?.name ?? t('areas.general'), { depth, color: area?.color, area: area ?? undefined, fold: hasSub }))}
        </ul>
        {isLead && (
          <Button variant="ghost" className="mt-3 w-full border-t border-zinc-200 text-zinc-500 dark:border-zinc-700" onClick={() => setCreating({ parentId: null })}>
            <Plus className="size-4" aria-hidden /> {t('areas.add')}
          </Button>
        )}
        {offerPrivate && (
          <Button variant="ghost" className={`w-full text-zinc-500 ${isLead ? '' : 'mt-3 border-t border-zinc-200 dark:border-zinc-700'}`} onClick={addPrivate} data-area-private-add="">
            <UserLock className="size-4" aria-hidden /> {t('areas.private.add')}
          </Button>
        )}
      </nav>
      )}
      <Suspense fallback={null}>
        {sorting && <AreaOrderSheet project={snapshot.project} areas={areas} onClose={() => setSorting(false)} />}
        {creating && <CreateArea snapshot={snapshot} areas={areas} meId={meId} parentId={creating.parentId} onClose={() => setCreating(null)} />}
        {settingsArea && <AreaSettings snapshot={snapshot} areas={areas} area={settingsArea} meId={meId} onClose={() => setSettings(null)} />}
        {moving && <MoveArea areas={areas} area={moving} meId={meId} isLead={isLead} onClose={() => setMoving(null)} />}
      </Suspense>
      <ConfirmDialog
        open={!!dissolving}
        onClose={() => setDissolving(null)}
        title={t('areas.dissolveTitle', { name: dissolving?.name ?? '' })}
        confirm={t('areas.dissolve')}
        onConfirm={() => {
          if (!dissolving) return;
          if (subtreeOf(areas, dissolving.id).has(filter)) choose(dissolving.parentId ?? 'alle');
          dissolveArea(dissolving);
          setDissolving(null);
        }}
      >
        {t('areas.dissolveText', { target: dissolving?.parentId ? (areas.find((a) => a.id === dissolving.parentId)?.name ?? '') : t('areas.general') })}
        {dissolving?.visibility === 'team' && !teamOnly(areas, dissolving.parentId) && <span className="mt-2 block font-medium">{t('areas.dissolveTeamOnly')}</span>}
        {dissolving?.visibility === 'private' && <span className="mt-2 block font-medium" data-area-private-warning="">{t('areas.private.dissolveWarning')}</span>}
      </ConfirmDialog>
    </>
  );
}

/**
 * 0.199.0: Unterbereiche einbeziehen (Vorgabe) oder nur die gewählte Ebene zeigen – wie ein Ordner. Persönlich je
 * Projekt; wirkt in allen Werkzeugen. Gedrückt = einbezogen.
 */
function SubToggle({ pid, on, className }: { pid: string; on: boolean; className: string }) {
  const label = on ? t('areas.subOn') : t('areas.subOff');
  const { handlers, tip } = useTip(label);
  return (
    <button type="button" aria-pressed={on} aria-label={t('areas.subInclude')} data-area-sub={on ? 'on' : 'off'} onClick={() => setAreaSubInclude(pid, !on)} {...handlers} className={on ? className : className.replace('text-zinc-500', 'text-[var(--color-accent-text)]').replace('dark:text-zinc-400', 'dark:text-[var(--color-accent-text)]')}>
      {/* Vorgabe neutral (Baum); „nur diese Ebene“ als Ordner in Akzentfarbe – abweichende Wahl fällt auf */}
      {on ? <ListTree className="size-4" aria-hidden /> : <Folder className="size-4" aria-hidden />}
      {tip}
    </button>
  );
}

/**
 * 0.198.1: Name eines Bereichs – bis zu zwei Zeilen (mit Silbentrennung) statt nach wenigen Zeichen abgeschnitten;
 * ist er trotzdem zu lang, zeigt ein Sofort-Hinweis den vollen Namen (kein verzögertes `title`).
 */
function AreaName({ label, active, pending, onChoose, icon, lock }: { label: string; active: boolean; pending: boolean; onChoose: () => void; icon: React.ReactNode; lock: 'team' | 'private' | null }) {
  const text = useRef<HTMLSpanElement>(null);
  const { handlers, tip } = useTip(label, { clipped: () => text.current, lead: icon });
  return (
    <button type="button" onClick={onChoose} {...handlers} aria-current={active ? 'true' : undefined} className={`flex min-h-10 min-w-0 flex-1 items-center gap-2 py-1 text-left text-sm leading-5 ${active ? 'font-medium' : ''} ${pending ? 'opacity-60' : ''}`}>
      {icon}
      <span ref={text} className="line-clamp-2 min-w-0 break-words hyphens-auto">{label}</span>
      {lock === 'team' && <Lock className="size-3.5 shrink-0 text-zinc-400" aria-label={t('areas.teamOnly')} />}
      {lock === 'private' && <UserLock className="size-3.5 shrink-0 text-zinc-400" aria-label={t('areas.private.mark')} data-area-private="" />}
      {tip}
    </button>
  );
}

/**
 * 0.198.1: „…“ einer Bereichszeile. Mit Maus nimmt es keinen Platz weg: es liegt erst bei Hover, Fokus oder offenem
 * Menü über dem rechten Rand der Zeile (Hintergrund wie die Zeile). Touch/ohne feinen Zeiger: immer sichtbar
 * (ADR 0043: Hover-Verstecken nur mit `pointer-fine:`).
 */
function RowActions({ active, children }: { active: boolean; children: React.ReactNode }) {
  const bg = active ? 'pointer-fine:bg-zinc-200 dark:pointer-fine:bg-zinc-800' : 'pointer-fine:bg-zinc-100 dark:pointer-fine:bg-zinc-900';
  return (
    <div data-area-actions="" className={`flex shrink-0 items-center rounded-lg pointer-fine:absolute pointer-fine:inset-y-0 pointer-fine:right-1 pointer-fine:pl-1 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100 pointer-fine:has-[[data-state=open]]:opacity-100 ${bg}`}>
      {children}
    </div>
  );
}

/** Keep the active area's symbol and color in the collapsed sidebar and its tooltip. */
function ActiveArea({ name, color, icon, className }: { name: string; color: string | null; icon?: AreaDto['icon']; className: string }) {
  const mark = icon ? <span style={{ color: color ?? undefined }}><SymbolIcon name={icon} /></span> : dot(color);
  const { handlers, tip } = useTip(name, { lead: mark });
  return (
    <button type="button" onClick={() => setAreaBarCollapsed(false)} {...handlers} aria-label={t('areas.activeExpand', { name })} data-area-active="" className={className}>
      {mark}
      {tip}
    </button>
  );
}

export function AreaTag({ areas, areaId }: { areas: AreaDto[]; areaId: string | null }) {
  const a = areaId ? areas.find((x) => x.id === areaId) : null;
  if (!a) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
      {dot(a.color)}
      {a.name}
      {teamOnly(areas, a.id) && <Lock className="size-3 text-zinc-400" aria-label={t('areas.teamOnly')} />}
      {isPrivateArea(areas, a.id) && <UserLock className="size-3 text-zinc-400" aria-label={t('areas.private.mark')} />}
    </span>
  );
}
