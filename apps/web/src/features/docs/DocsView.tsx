import { ContentAreaMenuItem } from '../areas/ContentAreaMenuItem.js';
import { ContentAreaDrag } from '../areas/ContentAreaDrag.js';
import { NoteCards } from './NoteCards.js';
import { JournalCapture } from '../journal/JournalCapture.js';
import '../../i18n/deLazy.js';
import { ExportSheet, ImportSheet } from './WikiPackage.js';
import { PageTransferSheet } from './PageTransfer.js';
import { touchRecent } from '../../platform/recent.js';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import type { Editor } from '@tiptap/react';
import { storage } from '../../platform/storage.js';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Pencil,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  History,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Printer,
  RotateCcw,
  Trash2,
  WifiOff,
  FileUp,
  Star,
  ListTree,
  ClipboardCheck,
  Link2,
  Paperclip,
  Pin,
  BadgeCheck,
} from 'lucide-react';
import { DetailSection } from '../../ui/DetailSection.js';
import { track } from '../../platform/saveStatus.js';
import type { AreaDto, PageBacklinkDto, PageDto, ProjectSnapshotDto } from '@werft/contracts';
import { AreaOriginChip, AreaPath } from '../areas/areaOrigin.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { formatWhen, t, locale } from '../../i18n/index.js';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { dismiss as dismissToast, toast } from '../../platform/toast.js';
import { todayIn } from '@werft/domain';
import { applyPageOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { keys, queryClient, usePage, usePages, usePageTrash, useTasks } from '../../platform/queries.js';
import { useQuery } from '@tanstack/react-query';
import { outbox } from '../../platform/sync.js';
import { usePaletteActions } from '../palette/CommandPalette.js';
import { Menu, MenuGroups, MenuItem } from '../../ui/Menu.js';
import { PageLookSheet, PageMark } from './PageLook.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { mayShare, ShareDialog } from '../share/ShareDialog.js';
import { ApprovalPanel } from '../approvals/ApprovalPanel.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { useRights } from '../../platform/rights.js';
import { CollabSession, personColor, useCoEditors, useCollab } from './collab.js';
import { CommentsPanel, useThreadStyles } from './Comments.js';
import { archivePage, childrenOf, createPage, descendants, movePage, renamePage, restorePage, saveVersion } from './docActions.js';
import { PageEditor, removeThreadMark } from './PageEditor.js';
import { printPage } from './print.js';
import { VersionsSheet } from './Versions.js';
import { nameOr } from '../../platform/names.js';
import { setItemPinned, usePinned } from '../project/pins.js';
import { Linked } from '../project/Linked.js';
import { NoteMetadata, NoteTemplateSheet, noteTags, noteDayLabel } from './NoteMetadata.js';
import { NoteFilterControls } from './NoteFilterControls.js';
import { emptyNoteFilters, filterNotes, noteFiltersActive } from './noteFilters.js';
import { PageTreeDrag, PageDragRow } from './PageTreeDrag.js';
import { NoteSidebar, useNoteOutline, useNotePanel, useWidePage, type NotePanel } from './NoteOutline.js';
import { closeSideSearch, useNoteSide } from './noteSide.js';
import { Material, materialStore, useMaterialRows, useNoteMaterial } from './NoteMaterial.js';

const NoteSide = lazy(() => import('./NoteSidePanel.js').then((m) => ({ default: m.NoteSide })));

/**
 * Notizen und Dokumente (Paket P12, Bedienvertrag „Notizen“). Seiten bilden je Projekt einen Baum; jede Seite wird
 * gemeinsam live geschrieben (Cursor der anderen sichtbar), Versionen sichern Stände, Kommentare hängen an
 * Textstellen. Klein anfangen: ohne Seiten nur „Erste Seite anlegen“; Papierkorb erscheint erst mit Inhalt.
 */
export function DocsView({
  snapshot,
  areas = NO_AREAS,
  areaFilter = 'alle',
  pageId,
  side,
  onOpenTask,
  meId,
  meName,
  createNew,
}: {
  snapshot: ProjectSnapshotDto;
  /** Bereiche (P14): im Baum nur Seiten des gewählten Bereichs (Unterseiten gehören zu ihrer Ober-Seite) */
  areas?: AreaDto[];
  areaFilter?: AreaFilter;
  pageId?: string;
  /** ADR 0226: Datei oder Termin angedockt neben der Notiz */
  side?: { fileId?: string; eventId?: string };
  onOpenTask?: (id: string) => void;
  meId: string;
  meName: string;
  createNew?: boolean;
}) {
  const rights = useRights();
  const projectId = snapshot.project.id;
  const navigate = useNavigate();
  const q = usePages(projectId);
  const pending = useOutboxEntries(outbox, projectId);
  const pages = useMemo(() => (q.data ? applyPageOverlays(q.data.items, pending) : null), [q.data, pending]);
  const trash = usePageTrash(projectId, !!q.data);
  const [pagePanel, setPagePanel] = useNotePanel(meId, projectId);
  const [showTrash, setShowTrash] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [porting, setPorting] = useState<null | 'export' | 'import'>(null);
  const open = useCallback((id: string | null) => void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: id ? { seite: id } : {} }), [navigate, projectId]);
  const add = useCallback(
    (parentId: string | null) => {
      if (!pages) return;
      open(createPage(projectId, pages, parentId, meId, undefined, newAreaId(areaFilter)));
    },
    [pages, projectId, meId, open, areaFilter],
  );

  // Aus der Befehlspalette („Neue Seite“): einmal anlegen und öffnen
  const created = useRef(false);
  useEffect(() => {
    if (!createNew || !pages || !meId || created.current) return;
    created.current = true;
    const id = createPage(projectId, pages, null, meId, undefined, newAreaId(areaFilter));
    void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: id }, replace: true });
  }, [createNew, pages, meId, projectId, navigate, areaFilter]);

  usePaletteActions('docs', [{ id: 'new-page', label: t('docs.new'), keywords: 'notiz seite dokument protokoll anlegen', icon: <FilePlus2 className="size-4" />, run: () => add(null) }]);

  // ADR 0136: ohne gewählte Seite öffnet die Startseite (falls festgelegt und sichtbar)
  const home = q.data?.home ?? null;
  // nur beim Betreten der Notizen – „Alle Seiten“ führt danach wieder zum Baum
  const homeUsed = useRef(!!pageId);
  useEffect(() => {
    if (homeUsed.current || !q.data) return;
    homeUsed.current = true;
    if (!pageId && home && !createNew) void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: home }, replace: true });
  }, [pageId, home, createNew, navigate, projectId, q.data]);

  if (q.isError && !q.data) return <Notice kind="error">{t('error.generic')}</Notice>;
  if (!pages) return <ViewSkeleton kind="split" />;
  const trashCount = trash.data?.items.length ?? 0;
  const templateSheet = templateOpen && <NoteTemplateSheet projectId={projectId} withEvents={snapshot.project.tools.includes('events')} onClose={() => setTemplateOpen(false)} onCreate={(title, template, noteDate, event) => {
    // ADR 0226: mit Termin – Bereich des Termins, Ablauf als Überschriften; der Termin öffnet gleich daneben
    const id = createPage(projectId, pages, null, meId, title, event ? event.areaId : newAreaId(areaFilter), { template, noteDate, ...(event ? { eventId: event.id } : {}) });
    setTemplateOpen(false);
    if (event) void navigate({ to: '/p/$projectId/notizen', params: { projectId }, search: { seite: id, termin: event.id } });
    else open(id);
  }} />;

  if (!pages.length && !pageId && !showTrash) {
    return (
      <div className="mx-auto max-w-md py-8 text-center">
        <FileText className="mx-auto size-10 text-zinc-300" aria-hidden />
        <p className="mt-3 font-medium">{t('docs.emptyTitle')}</p>
        <p className="mt-1 text-sm text-zinc-500">{t('docs.emptyHint')}</p>
        {rights.edit && (
          <Button variant="primary" className="mt-4" onClick={() => add(null)}>
            <FilePlus2 className="size-4" aria-hidden /> {t('docs.first')}
          </Button>
        )}
        {trashCount > 0 && rights.remove && (
          <Button variant="ghost" className="mt-2" onClick={() => setShowTrash(true)}>
            {t('docs.trash', { n: trashCount })}
          </Button>
        )}
        {/* ADR 0137: ein vorhandenes Handbuch gleich übernehmen */}
        {rights.edit && !rights.guest && (
          <Button variant="ghost" className="mt-2" onClick={() => setPorting('import')} data-wiki-import-open="">
            <FileUp className="size-4" aria-hidden /> {t('wiki.import')}
          </Button>
        )}
        {porting === 'import' && <ImportSheet projectId={projectId} pages={pages} areas={areas} areaId={newAreaId(areaFilter)} onClose={() => setPorting(null)} />}
        {rights.edit && <Button variant="ghost" className="mt-2" onClick={() => setTemplateOpen(true)} data-note-template-open=""><FileText className="size-4" aria-hidden />{t('noteTemplate.open')}</Button>}
        {templateSheet}
      </div>
    );
  }

  return (
    <div className="docs-layout" data-page-open={!!pageId}>
      <aside className="docs-tree min-w-0" aria-label={t('docs.tree')}>
        <PageTree pages={pages} currentId={pageId} projectId={projectId} onOpen={open} onAdd={add} areas={areas} matchArea={areaMatcher(areas, areaFilter)} home={home} />
        {areas.length > 0 && !childrenOf(pages, null).some((p) => areaMatcher(areas, areaFilter)(p.areaId)) && <p className="px-2 py-2 text-sm text-zinc-500">{t('areas.noPages')}</p>}
        <div className="mt-3 flex flex-col items-start gap-1 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          {rights.edit && (
            <Button variant="ghost" onClick={() => add(null)}>
              <FilePlus2 className="size-4" aria-hidden /> {t('docs.new')}
            </Button>
          )}
          {trashCount > 0 && rights.remove && (
            <Button variant="ghost" onClick={() => setShowTrash(true)}>
              <Trash2 className="size-4" aria-hidden /> {t('docs.trash', { n: trashCount })}
            </Button>
          )}
          {rights.edit && <Button variant="ghost" onClick={() => setTemplateOpen(true)} data-note-template-open=""><FileText className="size-4" aria-hidden />{t('noteTemplate.open')}</Button>}
          {/* ADR 0137: portables Wiki */}
          <Button variant="ghost" onClick={() => setPorting('export')} data-wiki-export-open="">
            <Download className="size-4" aria-hidden /> {t('wiki.export')}
          </Button>
          {rights.edit && !rights.guest && (
            <Button variant="ghost" onClick={() => setPorting('import')} data-wiki-import-open="">
              <FileUp className="size-4" aria-hidden /> {t('wiki.import')}
            </Button>
          )}
        </div>
      </aside>
      {porting === 'export' && <ExportSheet projectId={projectId} page={pages.find((p) => p.id === pageId) ?? null} onClose={() => setPorting(null)} />}
      {templateSheet}
      {porting === 'import' && <ImportSheet projectId={projectId} pages={pages} areas={areas} areaId={newAreaId(areaFilter)} onClose={() => setPorting(null)} />}
      <section className="docs-page min-w-0" aria-label={t('docs.page')}>
        {pageId ? (
          <PageView key={pageId} panel={pagePanel} onPanelChange={setPagePanel} snapshot={snapshot} pageId={pageId} pages={pages} trashed={trash.data?.items ?? []} meId={meId} meName={meName} onOpen={open} onAdd={add} />
        ) : (
          <ContentAreaDrag><NoteCards
            snapshot={snapshot}
            home={home}
            onOpen={open}
            pages={pages.filter((p) => {
              let root = p;
              while (root.parentId) root = pages.find((x) => x.id === root.parentId) ?? { ...root, parentId: null };
              return areaMatcher(areas, areaFilter)(root.areaId);
            })}
          /></ContentAreaDrag>
        )}
      </section>
      {pageId && side && onOpenTask && (
        <Suspense fallback={null}>
          <NoteSide snapshot={snapshot} areas={areas} fileId={side.fileId} eventId={side.eventId} onOpenTask={onOpenTask} onClose={() => void navigate({ to: '.', search: closeSideSearch } as never)} />
        </Suspense>
      )}
      <Sheet open={showTrash} onClose={() => setShowTrash(false)} title={t('docs.trashTitle')}>
        <p className="mb-3 text-sm text-zinc-500">{t('docs.trashHint')}</p>
        <ul className="space-y-1">
          {(trash.data?.items ?? []).map((p) => (
            <li key={p.id} className="flex min-h-11 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{p.title}</span>
              <span className="text-xs text-zinc-500">{p.archivedAt && formatWhen(p.archivedAt)}</span>
              {rights.remove && (
                <Button variant="ghost" onClick={() => restorePage(p)}>
                  <RotateCcw className="size-4" aria-hidden /> {t('docs.restore')}
                </Button>
              )}
            </li>
          ))}
          {!trashCount && <li className="text-sm text-zinc-500">{t('docs.trashEmpty')}</li>}
        </ul>
      </Sheet>
    </div>
  );
}

/* ---------- Seitenbaum ---------- */

function PageTree({
  pages,
  currentId,
  projectId,
  onOpen,
  onAdd,
  areas,
  matchArea,
  home,
}: {
  pages: PageDto[];
  currentId?: string;
  projectId: string;
  onOpen: (id: string) => void;
  onAdd: (parentId: string | null) => void;
  areas: AreaDto[];
  matchArea: (areaId: string | null) => boolean;
  home: string | null;
}) {
  const rights = useRights();
  // 0.321.1: zugeklappte Zweige bleiben zu – je Projekt gemerkt (wie Ansicht und Sortierung), bis man sie aufklappt
  const treeKey = `werft.docsTree.${projectId}`;
  const [collapsed, setCollapsedState] = useState<Set<string>>(() => new Set(storage.get<string[]>(treeKey) ?? []));
  const setCollapsed = useCallback((next: Set<string> | ((s: Set<string>) => Set<string>)) => setCollapsedState((old) => {
    const value = typeof next === 'function' ? next(old) : next;
    if (value !== old) storage.set(treeKey, [...value]);
    return value;
  }), [treeKey]);
  // gelöschte Seiten nicht ewig mitschleppen
  useEffect(() => {
    if (!pages.length) return;
    const ids = new Set(pages.map((p) => p.id));
    setCollapsed((s) => ([...s].every((id) => ids.has(id)) ? s : new Set([...s].filter((id) => ids.has(id)))));
  }, [pages, setCollapsed]);
  const parentPath=JSON.stringify((()=>{const ids:string[]=[];let page=pages.find(p=>p.id===currentId);while(page?.parentId && !ids.includes(page.parentId)){ids.push(page.parentId);page=pages.find(p=>p.id===page!.parentId);}return ids;})());
  useEffect(()=>{const ids=new Set<string>(JSON.parse(parentPath));setCollapsed(old=>[...ids].some(id=>old.has(id))?new Set([...old].filter(id=>!ids.has(id))):old);setFilters({...emptyNoteFilters});},[currentId,parentPath,setCollapsed]);

  const expand = useCallback((id: string) => setCollapsed(s => s.has(id) ? new Set([...s].filter(x => x !== id)) : s), [setCollapsed]);
  // ADR 0136: Suche im Seitenbaum – Treffer mit Pfad, ohne den Baum kennen zu müssen
  const [filters, setFilters] = useState({ ...emptyNoteFilters });
  const filtered = noteFiltersActive(filters);
  const allHits = filtered ? filterNotes(pages, filters, matchArea) : [];
  const hits = allHits.slice(0, 50);
  const parents = pages.filter((p) => childrenOf(pages, p.id).length > 0).map((p) => p.id);
  const setHome = (id: string | null) =>
    void api
      .put(`/api/projects/${projectId}/docs-home`, { opId: newOpId(), pageId: id })
      .then(() => queryClient.invalidateQueries({ queryKey: keys.pages(projectId) }))
      .catch((e) => toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' }));
  const [moving, setMoving] = useState<PageDto | null>(null);
  const [transferring, setTransferring] = useState<PageDto | null>(null);
  const [looking, setLooking] = useState<PageDto | null>(null);


  const node = (p: PageDto, depth: number): React.ReactNode => {
    const kids = childrenOf(pages, p.id);
    const siblings = childrenOf(pages, p.parentId);
    const i = siblings.findIndex((x) => x.id === p.id);
    const isOpen = !collapsed.has(p.id);
    const pending = p.version === 0;
    return (
      <li key={p.id}>
        <PageDragRow page={p} depth={depth} className={`group flex min-h-10 pointer-coarse:min-h-11 items-center gap-0.5 rounded-lg pr-1 ${currentId === p.id ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'}`}>
          {handle => <>
          {kids.length ? (
            <button
              type="button"
              aria-label={isOpen ? t('docs.collapse', { title: p.title }) : t('docs.expand', { title: p.title })}
              aria-expanded={isOpen}
              onClick={() => setCollapsed((s) => (s.has(p.id) ? new Set([...s].filter((x) => x !== p.id)) : new Set([...s, p.id])))}
              className="grid size-8 pointer-coarse:size-11 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700"
            >
              {isOpen ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
            </button>
          ) : (
            <span className="size-8 pointer-coarse:size-11 shrink-0" />
          )}
          <Link
            {...handle}
            draggable={false}
            data-page-drag={p.id}
            to="/p/$projectId/notizen"
            params={{ projectId }}
            search={{ seite: p.id }}
            aria-current={currentId === p.id ? 'page' : undefined}
            title={p.title}
            className={`min-w-0 flex-1 py-2 text-sm pointer-coarse:min-h-11 ${currentId === p.id ? 'font-medium' : ''} ${pending ? 'opacity-60' : ''}`}
          >
            <span className="flex min-w-0 items-center gap-2"><PageMark page={p} /><span className="docs-tree-title min-w-0">{p.title}</span></span>
          </Link>
          {depth === 0 && <AreaOriginChip areaId={p.areaId} className="max-w-28" />}
          {home === p.id && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label={t('docs.home')} role="img" data-home-mark="" />}
          {p.reviewDue && p.reviewDue < todayIso() && <span className="size-2 shrink-0 rounded-full bg-amber-500" aria-label={t('docs.dueOverdue', { date: p.reviewDue })} role="img" data-review-due="" />}
          {rights.edit && <Menu small label={t('docs.pageMenu', { title: p.title })} trigger={<MoreHorizontal className="size-4 text-zinc-400" aria-hidden />}>
            {() => (
              // 0.150 (ADR 0152): 1 Bearbeiten · 2 Organisieren · 5 Entfernen
              <MenuGroups
                groups={[
                  { key: 'open', items: <MenuItem onSelect={() => onAdd(p.id)}>{t('docs.addSub')}</MenuItem> },
                  {
                    key: 'organize',
                    items: (
                      <>
                        <MenuItem onSelect={() => setTimeout(() => setMoving(p), 0)}>{t('docs.moveTo')}</MenuItem>
                        <MenuItem disabled={i <= 0} onSelect={() => movePage(p, pages, p.parentId, siblings[i - 1]!.id)}>
                          {t('docs.moveUp')}
                        </MenuItem>
                        <MenuItem disabled={i >= siblings.length - 1} onSelect={() => movePage(p, pages, p.parentId, siblings[i + 2]?.id ?? null)}>
                          {t('docs.moveDown')}
                        </MenuItem>
                        <MenuItem disabled={i <= 0} onSelect={() => movePage(p, pages, siblings[i - 1]!.id, null)}>
                          {t('docs.indent')}
                        </MenuItem>
                        <MenuItem disabled={!p.parentId} onSelect={() => outdent(p, pages)}>
                          {t('docs.outdent')}
                        </MenuItem>
                        <MenuItem onSelect={() => setTimeout(() => setLooking(p), 0)}>{t('pageLook.menu')}</MenuItem>
                        {!rights.guest && <MenuItem onSelect={() => setTimeout(() => setTransferring(p), 0)}>{t('pageTransfer.menu')}</MenuItem>}
                        <ContentAreaMenuItem content={{ kind: 'page', projectId, item: p }} />
                        {!rights.guest && <MenuItem onSelect={() => setHome(home === p.id ? null : p.id)}>{home === p.id ? t('docs.unsetHome') : t('docs.setHome')}</MenuItem>}
                      </>
                    ),
                  },
                  {
                    key: 'remove',
                    items: rights.remove && (
                      <MenuItem danger onSelect={() => archivePage(p, pages)}>
                        {t('docs.toTrash')}
                      </MenuItem>
                    ),
                  },
                ]}
              />
            )}
          </Menu>}
          </>}
        </PageDragRow>
        {kids.length > 0 && isOpen && <ul>{kids.map((k) => node(k, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <>
      <div className="mb-2 space-y-2" data-tree-tools="">
        <Input value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} placeholder={t('docs.treeSearch')} aria-label={t('docs.treeSearch')} data-tree-search="" />
        <NoteFilterControls filters={filters} onChange={setFilters} tags={noteTags(pages.filter(p => matchArea(p.areaId)))} />
        {filtered && rights.edit && <p className="px-2 text-xs text-zinc-500">{t('docs.drag.filtered')}</p>}
        {!filtered && parents.length > 0 && (
          <div className="flex gap-2 text-xs">
            <button type="button" className="min-h-11 rounded px-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800" onClick={() => setCollapsed(new Set(parents))} data-tree-collapse-all="">
              {t('docs.collapseAll')}
            </button>
            <button type="button" className="min-h-11 rounded px-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800" onClick={() => setCollapsed(new Set())} data-tree-expand-all="">
              {t('docs.expandAll')}
            </button>
          </div>
        )}
      </div>
      {filtered ? (
        <ul className="space-y-0.5" aria-label={t('docs.treeSearch')} data-tree-hits="">
          {hits.map((p) => (
            <li key={p.id}>
              <Link to="/p/$projectId/notizen" params={{ projectId }} search={{ seite: p.id }} className="flex min-h-11 flex-col justify-center rounded-lg px-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900" data-tree-hit={p.title}>
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-medium">{p.title}</span>
                  <AreaOriginChip static areaId={breadcrumb(pages, p.id)[0]?.areaId ?? null} className="max-w-28" />
                </span>
                {p.parentId && <span className="truncate text-xs text-zinc-500">{breadcrumb(pages, p.id).slice(0, -1).map((x) => x.title).join(' › ')}</span>}
                {(p.noteDate || p.tags?.length > 0) && <span className="truncate text-xs text-zinc-500">{[p.noteDate ? noteDayLabel(p.noteDate) : '', ...(p.tags ?? [])].filter(Boolean).join(' · ')}</span>}
              </Link>
            </li>
          ))}
          {!hits.length && <li className="px-2 text-sm text-zinc-500">{t('docs.treeNoHit')}</li>}
          {allHits.length > hits.length && <li className="px-2 text-xs text-zinc-500">{t('noteMeta.moreHits', { shown: hits.length, total: allHits.length })}</li>}
        </ul>
      ) : (
      <PageTreeDrag pages={pages} enabled={rights.edit} onExpand={expand} onMove={(page, move) => movePage(page, pages, move.parentId, move.beforeId)}>
        <ul className="space-y-0.5">{childrenOf(pages, null).filter((p) => matchArea(p.areaId)).map((p) => node(p, 0))}</ul>
      </PageTreeDrag>
      )}
      {moving && <MoveSheet page={moving} pages={pages} onClose={() => setMoving(null)} onOpen={onOpen} />}
      {transferring && <PageTransferSheet projectId={projectId} page={transferring} onClose={() => setTransferring(null)} />}
      {looking && <PageLookSheet page={pages.find((x) => x.id === looking.id) ?? looking} onClose={() => setLooking(null)} />}
    </>
  );
}

/** Eine Ebene höher: direkt hinter die bisherige Ober-Seite */
function outdent(p: PageDto, pages: PageDto[]) {
  const parent = pages.find((x) => x.id === p.parentId);
  if (!parent) return;
  const siblings = childrenOf(pages, parent.parentId);
  const after = siblings[siblings.findIndex((x) => x.id === parent.id) + 1];
  movePage(p, pages, parent.parentId, after?.id ?? null);
}

/** Verschieben ohne Ziehen: Ziel-Seite (oder oberste Ebene) wählen; nie unter sich selbst */
function MoveSheet({ page, pages, onClose }: { page: PageDto; pages: PageDto[]; onClose: () => void; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const blocked = new Set([page.id, ...descendants(pages, page.id)]);
  const targets = pages.filter((p) => !blocked.has(p.id) && p.title.toLowerCase().includes(q.trim().toLowerCase()));
  const go = (parentId: string | null) => {
    movePage(page, pages, parentId, null);
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={t('docs.moveTitle', { title: page.title })}>
      <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('docs.moveSearch')} aria-label={t('docs.moveSearch')} />
      <ul className="mt-3 space-y-1">
        <li>
          <button type="button" disabled={!page.parentId} onClick={() => go(null)} className="min-h-11 w-full rounded-lg px-2 text-left text-sm font-medium hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">
            {t('docs.moveTop')}
          </button>
        </li>
        {targets.map((p) => (
          <li key={p.id}>
            <button type="button" disabled={p.id === page.parentId} onClick={() => go(p.id)} className="min-h-11 w-full rounded-lg px-2 text-left text-sm hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">
              {breadcrumb(pages, p.id).map((x) => x.title).join(' › ')}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

function breadcrumb(pages: PageDto[], id: string): PageDto[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const out: PageDto[] = [];
  let cur = byId.get(id);
  while (cur && out.length < 20) (out.unshift(cur), (cur = cur.parentId ? byId.get(cur.parentId) : undefined));
  return out;
}

/* ---------- Eine Seite ---------- */

function PageView({
  panel,
  onPanelChange,
  snapshot,
  pageId,
  pages,
  trashed,
  meId,
  meName,
  onOpen,
  onAdd,
}: {
  panel: NotePanel;
  onPanelChange: (panel: NotePanel) => void;
  snapshot: ProjectSnapshotDto;
  pageId: string;
  pages: PageDto[];
  trashed: PageDto[];
  meId: string;
  meName: string;
  onOpen: (id: string | null) => void;
  onAdd: (parentId: string | null) => void;
}) {
  const rights = useRights();
  const projectId = snapshot.project.id;
  // Audit F07: Seite an die Übersicht heften
  const isPinned = usePinned(projectId, !rights.guest && snapshot.project.tools.includes('overview'));
  const page = pages.find((p) => p.id === pageId);
  const [sharing, setSharing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  // Erst wenn der Server die Seite kennt, gibt es einen Raum (eine eben angelegte Seite wartet kurz)
  const confirmed = !!page && page.version > 0;
  const detail = usePage(projectId, pageId, confirmed);
  // AF14: geöffnete Notiz für „Weiterarbeiten“ merken
  useEffect(() => {
    if (confirmed) touchRecent('page', pageId);
  }, [confirmed, pageId]);
  const names = useMemo(() => new Map(snapshot.members.map((m) => [m.userId, m.name])), [snapshot.members]);
  const [session, setSession] = useState<CollabSession | null>(null);
  const user = useMemo(() => ({ name: meName || '?', color: personColor(meId || pageId) }), [meName, meId, pageId]);
  useEffect(() => {
    if (!confirmed || !meId) return;
    const s = new CollabSession(pageId, meId, user);
    setSession(s);
    return () => {
      s.close();
      setSession(null);
    };
  }, [pageId, confirmed, meId, user]);
  const snap = useCollab(session);
  const co = useCoEditors(session, snap?.generation ?? 0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pageRef, wide] = useWidePage();
  const commentsOpen = panel === 'comments';
  const outlineOpen = panel === 'outline';
  const outline = useNoteOutline(editor, pageId);
  const materialOpen = panel === 'material';
  const material = useNoteMaterial(editor);
  const openTasks = useTasks(projectId, 'open');
  const tasks = useMemo(() => openTasks.data?.pages.flatMap((p) => p.items) ?? [], [openTasks.data]);
  const materialRows = useMaterialRows(projectId, material.items, pages, tasks, snapshot.lists);
  // ADR 0226: auch die Leiste daneben (Datei/Termin) bietet das Material an
  useEffect(() => materialStore.set(pageId, materialRows));
  useEffect(() => () => materialStore.clear(pageId), [pageId]);
  const side = useNoteSide();
  const outlineButton = useRef<HTMLButtonElement>(null);
  const commentsButton = useRef<HTMLButtonElement>(null);
  const materialButton = useRef<HTMLButtonElement>(null);
  const closePanel = () => {
    if (wide) (outlineOpen ? outlineButton : materialOpen ? materialButton : commentsButton).current?.focus({ preventScroll: true });
    onPanelChange(null);
  };
  const [versions, setVersions] = useState(false);
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [draftThread, setDraftThread] = useState<{ id: string; quote: string } | null>(null);
  const threadStyle = useThreadStyles(projectId, pageId, activeThread);
  // ADR 0132: Lesemodus – ohne Bearbeitungsleisten, ruhige Lesebreite; ohne Bearbeitungsrecht immer
  const [readPref, setReadPref] = useState(() => {
    try {
      return localStorage.getItem('werft.docs.mode') === 'read';
    } catch {
      return false;
    }
  });
  const reading = rights.edit && readPref;
  const toggleRead = () => {
    const next = !readPref;
    setReadPref(next);
    try {
      localStorage.setItem('werft.docs.mode', next ? 'read' : 'edit');
    } catch {
      /* nur für diese Sitzung */
    }
  };

  usePaletteActions('docs-page', [
    { id: 'page-versions', label: t('docs.versions'), keywords: 'version verlauf wiederherstellen', icon: <History className="size-4" />, run: () => setVersions(true) },
    { id: 'page-outline', label: t('docs.outlineTitle'), keywords: 'inhalt abschnitte überschriften', icon: <ListTree className="size-4" />, run: () => onPanelChange('outline') },
    { id: 'page-material', label: t('noteSide.material'), keywords: 'material dateien unterlagen termine verweise sitzung', icon: <Paperclip className="size-4" />, run: () => onPanelChange('material') },
    { id: 'page-comments', label: t('docs.comments'), keywords: 'kommentare anmerkungen', icon: <MessageSquare className="size-4" />, run: () => onPanelChange('comments') },
    { id: 'page-sub', label: t('docs.addSub'), keywords: 'unterseite neue seite', icon: <FilePlus2 className="size-4" />, run: () => onAdd(pageId) },
  ]);

  const startComment = useCallback(
    (quote: string) => {
      if (!editor || editor.state.selection.empty) return;
      // Die Stelle sofort markieren (lebt im Text mit); ohne abgeschickten Kommentar wird sie wieder entfernt
      const id = newUuid();
      editor.chain().setMark('comment', { threadId: id }).run();
      setDraftThread({ id, quote });
      setActiveThread(id);
      onPanelChange('comments');
    },
    [editor, onPanelChange],
  );
  const cancelDraft = useCallback(() => {
    if (draftThread && editor) removeThreadMark(editor, draftThread.id);
    setDraftThread(null);
  }, [draftThread, editor]);
  const showThread = useCallback((id: string) => {
    setActiveThread(id);
    onPanelChange('comments');
  }, [onPanelChange]);

  if (!page) {
    const gone = trashed.find((p) => p.id === pageId);
    return (
      <div className="space-y-3 py-6">
        <Notice kind={gone ? 'info' : 'error'}>{gone ? t('docs.inTrash') : t('docs.gone')}</Notice>
        <div className="flex gap-2">
          {gone && (
            <Button onClick={() => restorePage(gone)}>
              <RotateCcw className="size-4" aria-hidden /> {t('docs.restore')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => onOpen(null)}>
            {t('docs.allPages')}
          </Button>
        </div>
      </div>
    );
  }

  const crumbs = breadcrumb(pages, pageId).slice(0, -1);
  const status = !snap
    ? null
    : snap.state === 'error'
      ? null
      : snap.state === 'offline'
        ? { icon: <WifiOff className="size-3.5" aria-hidden />, text: snap.saved ? t('docs.offline') : t('docs.offlineUnsaved') }
        : snap.saved
          ? { icon: <Check className="size-3.5" aria-hidden />, text: t('docs.saved') }
          : snap.error
            ? { icon: <AlertCircle className="size-3.5" aria-hidden />, text: t('docs.notSaved') }
            : { icon: <Loader2 className="size-3.5 animate-spin" aria-hidden />, text: t('docs.saving') };
  const d = detail.data;
  const contributors = (d?.contributors ?? []).map((id) => nameOr(names, id));
  const comments = (
    <CommentsPanel
      projectId={projectId}
      pageId={pageId}
      members={snapshot.members}
      meId={meId}
      isLead={snapshot.project.role === 'lead'}
      editor={editor}
      active={activeThread}
      onActive={setActiveThread}
      draft={draftThread}
      onDraftDone={(sent) => (sent ? setDraftThread(null) : cancelDraft())}
      onClose={() => closePanel()}
    />
  );

  return (
    // ADR 0230: rechte Leiste wächst mit (18–24rem), damit Kommentare, Inhalt und Material lesbar bleiben
    <div ref={pageRef} className={panel && wide ? 'grid grid-cols-[minmax(0,1fr)_clamp(18rem,32%,24rem)] gap-6' : ''}>
      {threadStyle}
      <article className={`min-w-0 ${reading ? 'docs-reading' : ''}`} data-doc-mode={reading ? 'read' : 'edit'}>
        <div className="mb-1 flex items-center gap-1 text-sm text-zinc-500">
          <button type="button" onClick={() => onOpen(null)} className="docs-back -ml-2 min-h-11 items-center gap-1 rounded-lg px-2 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <ArrowLeft className="size-4" aria-hidden /> {t('docs.allPages')}
          </button>
          <nav aria-label={t('docs.path')} className="docs-breadcrumb min-w-0 truncate">
            {crumbs.map((c) => (
              <span key={c.id}>
                <Link to="/p/$projectId/notizen" params={{ projectId }} search={{ seite: c.id }} className="hover:underline">
                  {c.title}
                </Link>
                {' › '}
              </span>
            ))}
          </nav>
        </div>
        <div className="flex items-start gap-2">
          <TitleInput page={page} readOnly={reading} />
          {rights.edit && (
            <Button variant="ghost" aria-pressed={readPref} onClick={toggleRead} data-doc-read-toggle="" title={t(readPref ? 'docs.toEdit' : 'docs.toRead')}>
              {readPref ? <Pencil className="size-4" aria-hidden /> : <BookOpen className="size-4" aria-hidden />}
              <span className="hidden sm:inline">{t(readPref ? 'docs.toEdit' : 'docs.toRead')}</span>
              <span className="sr-only sm:hidden">{t(readPref ? 'docs.toEdit' : 'docs.toRead')}</span>
            </Button>
          )}
          <Button ref={outlineButton} variant="ghost" aria-label={t('docs.outlineTitle')} title={t('docs.outlineTitle')} aria-expanded={outlineOpen} data-outline-toggle="" onClick={() => onPanelChange(outlineOpen ? null : 'outline')}>
            <ListTree className="size-4" aria-hidden />
          </Button>
          {/* ADR 0226: nur mit Verweisen (Regel R2) – oder solange der Reiter offen ist */}
          {(material.items.length > 0 || materialOpen) && (
            <Button ref={materialButton} variant="ghost" aria-label={t('noteSide.material')} title={t('noteSide.material')} aria-expanded={materialOpen} data-material-toggle="" onClick={() => onPanelChange(materialOpen ? null : 'material')}>
              <Paperclip className="size-4" aria-hidden />
              <span className="text-xs">{material.items.length}</span>
            </Button>
          )}
          <Button ref={commentsButton} variant="ghost" aria-label={t('docs.comments')} title={t('docs.comments')} onClick={() => onPanelChange(commentsOpen ? null : 'comments')} aria-pressed={commentsOpen}>
            <MessageSquare className="size-4" aria-hidden />
            {d?.openComments ? <span className="text-xs">{d.openComments}</span> : null}
          </Button>
          <Menu label={t('docs.pageActions')} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
            {/* 0.150 (ADR 0152): 1 Bearbeiten · 3 Zusammenarbeiten · 4 Weiterverwenden/Nachsehen · 5 Entfernen */}
            <MenuGroups
              groups={[
                {
                  key: 'open',
                  items: (
                    <>
                      {rights.edit && (
                        <MenuItem onSelect={() => onAdd(pageId)}>
                          <FilePlus2 className="size-4" aria-hidden /> {t('docs.addSub')}
                        </MenuItem>
                      )}
                      {rights.edit && (
                        <MenuItem onSelect={() => void (session?.flush() ?? Promise.resolve()).then(() => saveVersion(projectId, pageId))}>
                          <Check className="size-4" aria-hidden /> {t('docs.saveVersion')}
                        </MenuItem>
                      )}
                    </>
                  ),
                },
                {
                  key: 'collaborate',
                  items: (
                    <>
                      {rights.edit && !rights.guest && (
                        <MenuItem onSelect={() => setTimeout(() => setReviewing(true), 0)}>
                          <ClipboardCheck className="size-4" aria-hidden /> {t('docs.review')}
                        </MenuItem>
                      )}
                      {/* P20: Seite per Link teilen */}
                      {mayShare(snapshot.project) && (
                        <MenuItem onSelect={() => setTimeout(() => setSharing(true), 0)}>
                          <Link2 className="size-4" aria-hidden /> {t('share.menu')}
                        </MenuItem>
                      )}
                      {snapshot.project.tools.includes('overview') && !rights.guest && (
                        <MenuItem onSelect={() => setItemPinned(projectId, 'page', pageId, page.title, !isPinned('page', pageId))}>
                          <Pin className="size-4" aria-hidden /> {isPinned('page', pageId) ? t('pin.off') : t('pin.on')}
                        </MenuItem>
                      )}
                    </>
                  ),
                },
                {
                  key: 'reuse',
                  items: (
                    <>
                      <ContentAreaMenuItem content={{ kind: 'page', projectId, item: page }} />
                      <JournalCapture menu source={{ projectId, kind: 'page', id: pageId, title: page.title, areaId: page.areaId }} />
                      <MenuItem onSelect={() => void download(session, pageId, 'md')}>
                        <Download className="size-4" aria-hidden /> {t('docs.exportMd')}
                      </MenuItem>
                      <MenuItem onSelect={() => void download(session, pageId, 'docx')}>
                        <Download className="size-4" aria-hidden /> {t('docs.exportDocx')}
                      </MenuItem>
                      <MenuItem onSelect={() => void downloadPdf(session, pageId)}>
                        <Download className="size-4" aria-hidden /> {t('docs.exportPdf')}
                      </MenuItem>
                      <MenuItem onSelect={() => void (session?.flush() ?? Promise.resolve()).then(() => printPage(pageId))}>
                        <Printer className="size-4" aria-hidden /> {t('docs.print')}
                      </MenuItem>
                      <MenuItem onSelect={() => setTimeout(() => setVersions(true), 0)}>
                        <History className="size-4" aria-hidden /> {t('docs.versions')}
                      </MenuItem>
                    </>
                  ),
                },
                {
                  key: 'remove',
                  items: rights.remove && (
                    <MenuItem danger onSelect={() => (archivePage(page, pages), onOpen(page.parentId))}>
                      <Trash2 className="size-4" aria-hidden /> {t('docs.toTrash')}
                    </MenuItem>
                  ),
                },
              ]}
            />
          </Menu>
        </div>
        {sharing && <ShareDialog open onClose={() => setSharing(false)} project={snapshot.project} kind="page" targetId={page.id} title={page.title || t('docs.untitled')} />}
        {reviewing && <ReviewSheet page={page} snapshot={snapshot} onClose={() => setReviewing(false)} />}
        {/* ADR 0232: voller Bereichspfad (Unterseiten gehören zum Bereich ihrer obersten Seite) */}
        <AreaPath areaId={breadcrumb(pages, page.id)[0]?.areaId ?? null} className="mt-1" />
        <NoteMetadata page={page} pages={pages} editable={rights.edit && !reading && page.version > 0} />
        {/* ADR 0136: Wissenspflege – nur, wenn etwas festgelegt ist */}
        {(page.reviewOwnerId || page.reviewedOn || page.reviewDue) && (
          <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-zinc-500" data-page-review="">
            {page.reviewOwnerId && <span>{t('docs.reviewMeta', { name: nameOr(names, page.reviewOwnerId) })}</span>}
            {page.reviewedOn && <span>{t('docs.reviewedMeta', { date: dayLabel(page.reviewedOn) })}</span>}
            {page.reviewDue &&
              (page.reviewDue < todayIso() ? (
                <span className="font-medium text-amber-700 dark:text-amber-400" data-review-overdue="">
                  {t('docs.dueOverdue', { date: dayLabel(page.reviewDue) })}
                </span>
              ) : (
                <span>{t('docs.dueMeta', { date: dayLabel(page.reviewDue) })}</span>
              ))}
          </p>
        )}
        {/* Abnahme 0.49 F03: eine ruhige Metazeile (zuletzt geändert bzw. angelegt) – Weiteres aufklappbar, ohne doppelte Namen */}
        {(() => {
          const updated = (page.updatedBy || page.updatedByLink) && page.updatedAt !== page.createdAt;
          const updatedName = page.updatedByLink ? t('former.link', { name: page.updatedByLink }) : nameOr(names, page.updatedBy);
          const createdName = nameOr(names, page.createdBy);
          const others = contributors.filter((n) => n !== (updated ? updatedName : createdName) && n !== createdName);
          const extra = updated || others.length > 0;
          return (
            <div className="mt-1 flex flex-wrap items-start gap-x-2 gap-y-1 text-xs text-zinc-500" data-page-meta="">
              {extra ? (
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer list-none">
                    {updated ? t('docs.updatedBy', { name: updatedName, when: formatWhen(page.updatedAt) }) : t('docs.createdBy', { name: createdName, when: formatWhen(page.createdAt) })}
                    <span className="ml-1 underline decoration-dotted">{t('docs.metaMore')}</span>
                  </summary>
                  <span className="mt-1 block">{t('docs.createdBy', { name: createdName, when: formatWhen(page.createdAt) })}</span>
                  {others.length > 0 && <span className="block" title={others.join(', ')}>{t('docs.contributors', { names: others.slice(0, 6).join(', ') + (others.length > 6 ? ` +${others.length - 6}` : '') })}</span>}
                </details>
              ) : (
                <span className="min-w-0 flex-1">{t('docs.createdBy', { name: createdName, when: formatWhen(page.createdAt) })}</span>
              )}
              {status && (
                <span role="status" className="ml-auto inline-flex items-center gap-1">
                  {status.icon} {status.text}
                </span>
              )}
            </div>
          );
        })()}
        {co.length > 0 && (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-500" aria-live="polite">
            {t('docs.coEditing')}
            {co.map((p) => (
              <span key={p.name} className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                <span className="size-2 rounded-full" style={{ background: p.color }} aria-hidden />
                {p.name}
              </span>
            ))}
          </p>
        )}
        {snap?.lost && (
          <div role="alert" className="mt-3 space-y-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <p>{t('docs.lost')}</p>
            <details className="text-xs">
              <summary className="cursor-pointer font-medium">{t('docs.lostShow')}</summary>
              <div className="werft-doc mt-1 max-h-60 overflow-auto rounded border border-amber-200 bg-white/60 p-2 dark:border-amber-900 dark:bg-black/20" dangerouslySetInnerHTML={{ __html: snap.lost }} />
            </details>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  if (editor && snap.lost) editor.chain().focus('end').insertContent(snap.lost).run();
                  session?.dismissLost();
                }}
              >
                {t('docs.lostAppend')}
              </Button>
              <Button variant="ghost" onClick={() => session?.dismissLost()}>
                {t('docs.lostDiscard')}
              </Button>
            </div>
          </div>
        )}
        {snap?.state === 'error' ? (
          <div className="mt-3">
            <Notice kind="error">{snap.error ?? t('docs.collabError')}</Notice>
          </div>
        ) : snap?.error ? (
          <div className="mt-3">
            <Notice kind="info">{snap.error}</Notice>
          </div>
        ) : null}

        <div className="mt-3">
          {session && snap?.ready ? (
            <PageEditor
              key={snap.generation}
              session={session}
              generation={snap.generation}
              user={user}
              pageId={pageId}
              projectId={projectId}
              tasks={tasks}
              onEditor={setEditor}
              onComment={startComment}
              onThread={showThread}
              readOnly={snap.state === 'error'}
              reading={reading}
            />
          ) : snap?.state !== 'error' ? (
            <p className="flex min-h-40 items-center justify-center gap-2 text-sm text-zinc-500">
              <Loader2 className="size-4 animate-spin" aria-hidden /> {!confirmed ? t('docs.creating') : snap?.state === 'offline' ? t('docs.waiting') : t('docs.connecting')}
            </p>
          ) : null}
        </div>
        {/* ADR 0176 (S4): Der Editor bleibt großzügig; nur Beziehungen und Abnahme stehen darunter als Abschnitte */}
        <div className="mt-6 space-y-4">
          <DetailSection id={`page-${pageId}-relations`} title={t('docs.sec.relations')} icon={Link2} data-detail-section="beziehungen">
            {/* Audit F10: Verknüpfungen der Seite */}
            <Linked projectId={projectId} self={{ kind: 'page', id: pageId }} tools={snapshot.project.tools} projectKey={snapshot.project.key} />
            <Backlinks projectId={projectId} pageId={pageId} />
          </DetailSection>
          {/* Etappe C: Abnahme dieser Notiz (feste Version) */}
          <DetailSection id={`page-${pageId}-approval`} title={t('docs.sec.approval')} icon={BadgeCheck} data-detail-section="abnahme">
            <ApprovalPanel projectId={projectId} kind="page" targetId={pageId} title={page.title || t('docs.untitled')} bare />
          </DetailSection>
        </div>
      </article>
      <NoteSidebar
        panel={panel}
        wide={wide}
        onChange={onPanelChange}
        onClose={closePanel}
        outline={outline}
        comments={comments}
        material={(onNavigate) => (
          <Material material={material} rows={materialRows} onNavigate={onNavigate} onOpen={(r) => (r.kind === 'page' ? onOpen(r.id) : side.open({ kind: r.kind, id: r.id }))} />
        )}
      />
      {versions && <VersionsSheet projectId={projectId} pageId={pageId} names={names} onClose={() => setVersions(false)} session={session} />}
    </div>
  );
}

/** Titel direkt in der Seite bearbeiten (Enter oder Verlassen speichert) */
function TitleInput({ page, readOnly }: { page: PageDto; readOnly?: boolean }) {
  const rights = useRights();
  const [v, setV] = useState(page.title);
  const focused = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!focused.current) setV(page.title);
  }, [page.title]);
  // Audit F03: langer Titel bricht um statt abgeschnitten zu werden – Höhe folgt dem Inhalt
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  const commit = () => {
    const x = v.trim();
    if (x && x !== page.title) renamePage(page, x.slice(0, 200));
    else setV(page.title);
  };
  return (
    <textarea
      ref={box}
      rows={1}
      value={v}
      readOnly={!rights.edit || readOnly}
      aria-label={t('docs.title')}
      maxLength={200}
      onChange={(e) => setV(e.target.value.replace(/\n/g, ' '))}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
          // Weiter im Text
          setTimeout(() => document.querySelector<HTMLElement>('.werft-doc[contenteditable="true"]')?.focus(), 0);
        } else if (e.key === 'Escape') {
          setV(page.title);
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      className="min-h-11 min-w-0 flex-1 resize-none overflow-hidden rounded-lg bg-transparent px-1 py-1 text-xl leading-snug font-semibold outline-none focus:bg-zinc-50 sm:text-2xl dark:focus:bg-zinc-900"
    />
  );
}

/** Export: vorher speichern lassen, dann als Datei herunterladen */
async function download(session: CollabSession | null, pageId: string, format: 'md' | 'docx') {
  await session?.flush();
  const a = document.createElement('a');
  a.href = `/api/pages/${pageId}/export?format=${format}`;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

/** 0.309: PDF im Corporate Design vom Server (LibreOffice) – Fehler als Hinweis statt Fehlerseite */
async function downloadPdf(session: CollabSession | null, pageId: string) {
  await session?.flush();
  const id = toast(t('docs.pdfBusy'), { ms: 60_000 });
  try {
    const r = await fetch(`/api/pages/${pageId}/export?format=pdf`, { credentials: 'same-origin' });
    if (!r.ok) {
      const body = (await r.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message ?? t('error.generic'));
    }
    const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? 'Notiz.pdf');
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    dismissToast(id);
  } catch (err) {
    dismissToast(id);
    toast(err instanceof Error ? err.message : t('error.generic'), { kind: 'error' });
  }
}

const NO_AREAS: AreaDto[] = [];

const todayIso = () => todayIn('Europe/Berlin');
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
/** ADR 0136: automatische Rückverweise – nur Seiten, die die Person sieht */
function Backlinks({ projectId, pageId }: { projectId: string; pageId: string }) {
  const q = useQuery({ queryKey: ['p', projectId, 'pages', 'backlinks', pageId], queryFn: () => api.get<{ items: PageBacklinkDto[] }>(`/api/pages/${pageId}/backlinks`), staleTime: 10_000 });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section aria-label={t('docs.backlinks')} className="space-y-1" data-backlinks="">
      <h4 className="text-sm font-medium">{t('docs.backlinks')}</h4>
      <ul>
        {items.map((b) => (
          <li key={b.id}>
            <Link to="/p/$projectId/notizen" params={{ projectId }} search={{ seite: b.id }} className="flex min-h-11 flex-col justify-center text-sm hover:underline" data-backlink={b.title}>
              <span className="truncate">{b.title}</span>
              {b.path.length > 0 && <span className="truncate text-xs text-zinc-500">{b.path.join(' › ')}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** ADR 0136: Wissenspflege – alles optional, keine Pflichtfreigabe */
function ReviewSheet({ page, snapshot, onClose }: { page: PageDto; snapshot: ProjectSnapshotDto; onClose: () => void }) {
  const [owner, setOwner] = useState(page.reviewOwnerId ?? '');
  const [reviewed, setReviewed] = useState(page.reviewedOn ?? '');
  const [due, setDue] = useState(page.reviewDue ?? '');
  const people = snapshot.members.filter((m) => m.role !== 'guest' && !m.viaLink);
  async function save() {
    try {
      await track(`page:${page.id}`, 'page.review', t('docs.reviewTitle'), api.patch(`/api/pages/${page.id}/review`, { opId: newOpId(), expectedVersion: page.version, patch: { ownerId: owner || null, reviewedOn: reviewed || null, reviewDue: due || null } }), { projectId: page.projectId });
      void queryClient.invalidateQueries({ queryKey: keys.pages(page.projectId) });
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' });
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('docs.reviewTitle')}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        data-review-sheet=""
      >
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('docs.reviewHint')}</p>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t('docs.reviewOwner')}</span>
          <select value={owner} onChange={(e) => setOwner(e.target.value)} className="min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 dark:border-zinc-700 dark:bg-zinc-900" data-review-owner="">
            <option value="">{t('docs.reviewNobody')}</option>
            {people.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t('docs.reviewedOn')}</span>
            <Input type="date" value={reviewed} onChange={(e) => setReviewed(e.target.value)} data-review-on="" />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t('docs.reviewDue')}</span>
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} data-review-due-input="" />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" onClick={() => setReviewed(todayIso())} data-review-today="">
            {t('docs.reviewNow')}
          </Button>
          <span className="flex-1" />
          <Button type="submit" variant="primary" data-review-save="">
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
