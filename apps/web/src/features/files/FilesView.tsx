import { useContentDrag } from '../areas/ContentAreaDrag.js';
import { FileFolderDrag, FolderDropFrame, useFolderDrop, useFolderMoves } from './FileFolderMove.js';
import { folderMoveFallback } from './fileFolderActions.js';
import { ContentAreaMenuItem } from '../areas/ContentAreaMenuItem.js';
import '../../i18n/deLazy.js';
import { FileInsights } from './FileInsights.js';
import { useExportSource } from '../../platform/viewExport.js';
import { ExportButton } from '../export/ExportButton.js';
import { EmptyState } from '../../ui/Tool.js';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { lazy, Suspense } from 'react';
import { Cloud, Plus } from 'lucide-react';
const TextFileEditor = lazy(() => import('./TextFileEditor.js'));
const WebLinkSheet = lazy(() => import('./WebLinkSheet.js'));
const DrivePicker = lazy(() => import('./DrivePicker.js'));
const InspectionsSheet = lazy(() => import('../inspections/InspectionsSheet.js'));
import { useNavigate } from '@tanstack/react-router';
import { ArrowRightLeft, ChevronRight, ListChecks, Tag as TagIcon, Download, Eye, FolderInput, FolderMinus, FolderOpen, Layers, Link, Pencil, Link2, File as FileIcon, FileImage, FileText, Folder, FolderPlus, ListTodo, MessageSquare, MoreHorizontal, Pin, Paperclip, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import { formatBytes } from '@werft/domain';
import { useProjectDrives } from './drives.js';
import type { AreaDto, FileDto, FileTagDto, FileViewState, FolderDto, ProjectSnapshotDto, TaskDto } from '@werft/contracts';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { areaMatcher, newAreaId, useAreaChosen, type AreaFilter } from '../areas/areaActions.js';
import { formatWhen, t, locale } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { applyFileOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { useFile, useFileAttachments, useFileQuery, useFileTags, useFileTrash, useFolderContent, useTasks } from '../../platform/queries.js';
import { TagChips, TagSheet } from './FileTags.js';
import { FileGrid, GridSizeSlider, useGridSize } from './FileGrid.js';
import { LayoutSwitch, stateOf, ViewsMenu } from './FileViews.js';
import { SelectionBar } from './FileSelection.js';
import { FileToolbar, FilterChips, FILTER_KEYS, narrowing, queryString, resetPatch, searching, shownDate, sortFiles, useFileSort, useStableOrder, type FileFilters } from './FileOrder.js';
import { LinkSheet } from '../project/Linked.js';
import { outbox } from '../../platform/sync.js';
import { Menu, MenuGroups, MenuItem } from '../../ui/Menu.js';
import { TargetPicker, type TargetOption } from '../../ui/TargetPicker.js';
import { FileTransferSheet } from './FileTransfer.js';
import { mayShare, ShareDialog } from '../share/ShareDialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';
import { ListSkeleton, LoadError, Loading, StaleNotice } from '../../ui/Skeleton.js';
import { InlineName } from '../project/TaskList.js';
import {
  createFolder,
  createFolderNow,
  answerUpload,
  dismissUpload,
  dissolveFolder,
  findCachedFile,
  renameFile,
  renameFolder,
  restoreFile,
  retryUpload,
  trashFile,
  uploadFiles,
  useFileUploads,
} from './fileActions.js';
import { ApprovalBadge, downloadUrl, FilePreview } from './FilePreview.js';
import { touchOnly } from '../../platform/pointer.js';
import { toast } from '../../platform/toast.js';
import { setItemPinned, usePinned } from '../project/pins.js';
import { preview } from '../../platform/preview.js';
import { rememberedFilters } from './filePreferences.js';
import { useFileFilters } from './useFileFilters.js';

export type FilesMode = 'ablage' | 'papierkorb' | 'aufgaben';

/**
 * Projektablage (Paket P11, Bedienvertrag „Dateien“). Ordner und Dateien, Hochladen per Knopf, Ziehen oder Einfügen;
 * gleicher Name im selben Ordner wird eine neue Fassung. „An Aufgaben“ zeigt die Anhänge der Aufgaben, „Papierkorb“
 * das Gelöschte – beide Einstiege erscheinen nur, wenn es dort etwas gibt (Regel R2).
 */
export function FilesView({
  snapshot,
  meId,
  areas = NO_AREAS,
  areaFilter = 'alle',
  folderId,
  mode,
  fileId,
  onOpenTask,
}: {
  snapshot: ProjectSnapshotDto;
  meId: string;
  /** Bereiche (P14): auf oberster Ebene nur Ordner des gewählten Bereichs */
  areas?: AreaDto[];
  areaFilter?: AreaFilter;
  folderId: string | null;
  mode: FilesMode;
  fileId?: string;
  onOpenTask: (id: string) => void;
}) {
  const rights = useRights();
  const projectId = snapshot.project.id;
  const viewer = `${meId}${preview() ? `:guest:${preview()!.userId}` : ''}`;
  const navigate = useNavigate();
  const q = useFolderContent(projectId, folderId);
  const pending = useOutboxEntries(outbox, projectId);
  const baseContent = q.data ?? folderMoveFallback(projectId,folderId,pending);
  const content = baseContent ? applyFileOverlays(baseContent, pending, folderId) : null;
  const uploads = useFileUploads(projectId);
  // AF21: Ziel beim Ablegen benennen – aktueller Ordner, ein Ordner der Liste oder (eine Datei) als neue Fassung
  const [dragging, setDragging] = useState<DropTarget | null>(null);
  const [addingFolder, setAddingFolder] = useState(false);
  const [linking, setLinking] = useState<FileDto | null>(null);
  const [newText, setNewText] = useState<{ format: 'txt' | 'md'; folderId: string | null } | null>(null);
  /** ADR 0339: Protokolle vor Ort */
  const [inspections, setInspections] = useState(false);
  const [newLink, setNewLink] = useState<{ folderId: string | null } | null>(null);
  // ADR 0363: link or copy files from an external storage service
  const [drivePick, setDrivePick] = useState<{ folderId: string | null } | null>(null);
  const drives = useProjectDrives(projectId, rights.edit && !rights.guest);
  const input = useRef<HTMLInputElement>(null);

  // 0.149: Suche und Filter stehen in der Adresse – Vorschau, Zurück und Neuladen behalten sie
  const filters = useFileFilters(projectId, viewer, mode);
  const [sort, setSort] = useFileSort(projectId, viewer);
  const [gridSize, setGridSize] = useGridSize();
  const go = (search: { ordner?: string | null; ablage?: FilesMode; datei?: string }, keep: FileFilters = (search.ablage ?? 'ablage') === 'ablage' ? mode === 'ablage' ? filters : rememberedFilters(projectId, viewer) : {}, replace = false) =>
    void navigate({
      to: '/p/$projectId/dateien',
      params: { projectId },
      replace,
      search: {
        ...(search.ordner ? { ordner: search.ordner } : {}),
        ...(search.ablage && search.ablage !== 'ablage' ? { ablage: search.ablage } : {}),
        ...(search.datei ? { datei: search.datei } : {}),
        ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined && v !== '')),
      },
    });
  /** In einen Ordner wechseln: Filter bleiben, Suche und „Gesamtes Projekt“ enden (man ist jetzt dort) */
  const goFolder = (id: string | null) => go({ ordner: id }, { ...filters, suche: undefined, umfang: undefined });
  // immer auf den neuesten Stand aufsetzen (verzögerte Sucheingabe darf eine eben gewählte Einstellung nicht überschreiben)
  const latest = useRef(filters);
  latest.current = filters;
  const setFilters = (patch: Partial<FileFilters>) => {
    latest.current = { ...latest.current, ...patch };
    go({ ordner: folderId, ablage: mode }, latest.current, 'suche' in patch);
  };
  const openFile = (f: FileDto) => go({ ordner: folderId, ablage: mode, datei: f.id });
  // 0.203.5: Bereich in der Leiste gewählt → raus aus dem Ordner (er gehört zum alten Bereich), oberste Ebene zeigen.
  // Filter und Darstellung bleiben; eine offene Vorschau schließt.
  useAreaChosen(projectId, () => {
    if (folderId || fileId) go({ ordner: null, ablage: mode });
  });
  // 0.152: gespeicherte Ansicht öffnen – Ordner, Filter und Darstellung aus der Ansicht, Sortierung übernehmen
  const openView = (v: FileViewState) => {
    if (v.sort) setSort({ key: v.sort, dir: v.dir ?? 'asc' });
    const next: FileFilters = {};
    for (const k of FILTER_KEYS) if (v[k as keyof FileViewState] !== undefined) (next as Record<string, unknown>)[k] = v[k as keyof FileViewState];
    go({ ordner: v.ordner ?? null }, next);
  };
  const tags = useFileTags(projectId, mode === 'ablage').data;
  // 0.153 (ADR 0155): Auswahl – einzelne Dateien; Wechsel von Ordner, Bereich oder Filtern hebt sie auf (mit Hinweis)
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  const [selecting, setSelecting] = useState(false);
  const scopeKey = `${folderId}|${queryString(filters, sort, folderId)}|${mode}`;
  const lastScope = useRef(scopeKey);
  useEffect(() => {
    if (lastScope.current === scopeKey) return;
    lastScope.current = scopeKey;
    setSel((old) => {
      if (old.size) toast(t('fsel.cleared'));
      return old.size ? new Set() : old;
    });
  }, [scopeKey]);
  const toggleSel = (id: string) =>
    setSel((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const isSearch = mode === 'ablage' && searching(filters);
  // Zähler für den Filterdialog auch ohne aktive Eingrenzung – erst, wenn er einmal geöffnet wurde
  const [countsWanted, setCountsWanted] = useState(false);
  const fq = useFileQuery(projectId, queryString(filters, sort, folderId), mode === 'ablage' && (isSearch || countsWanted));
  // T06: solange alte Treffer für eine neue Eingrenzung stehen, keine Sammelaktion auf einer Mischung
  const updating = isSearch && fq.isPlaceholderData && fq.isFetching;
  const fqData = fq.data?.pages;
  const result = fqData?.[fqData.length - 1];
  const hits = useMemo(() => fqData?.flatMap((p) => p.files) ?? NO_FILES, [fqData]);

  // Einfügen (Strg+V) lädt Dateien in den offenen Ordner – außer beim Tippen in einem Feld
  useEffect(() => {
    if (mode !== 'ablage' || !rights.edit) return;
    const onPaste = (e: ClipboardEvent) => {
      const el = document.activeElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      uploadHereRef.current(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [projectId, folderId, mode]);

  const folders = content?.folders ?? NO_FOLDERS;
  const byId = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const path: FolderDto[] = [];
  for (let id = folderId; id; id = byId.get(id)?.parentId ?? null) {
    const f = byId.get(id);
    if (!f || path.includes(f)) break;
    path.unshift(f);
  }
  // Bereiche (P14): oben nur die Ordner des gewählten Bereichs; lose Dateien gehören zu „Allgemein“
  const matchArea = areaMatcher(areas, areaFilter);
  const allChildren = folders.filter((f) => f.parentId === folderId && (folderId !== null || matchArea(f.areaId)));
  const areaFiles = folderId === null && areaFilter !== 'alle' && areaFilter !== 'allgemein' ? NO_FILES : (content?.files ?? NO_FILES);
  const sortedFiles = useMemo(() => (areaFiles === NO_FILES ? NO_FILES : sortFiles(areaFiles, sort)), [areaFiles, sort]);
  const list = useRef<HTMLUListElement>(null);
  // 0.149: Suche/Filter zeigen Treffer vom Server; Ordner nur bei reiner Namenssuche im Ordner (Name passt).
  // Während in der Liste bedient wird, wandern Zeilen nicht (G: keine Zeilen unter dem Zeiger verschieben).
  const looseFiles = useStableOrder(isSearch ? hits : sortedFiles, list);
  const needle = filters.suche?.trim().toLocaleLowerCase(locale);
  const folderMatch = isSearch && filters.umfang !== 'projekt' && !!needle && !narrowing({ ...filters, suche: undefined });
  const children = !isSearch ? allChildren : folderMatch ? allChildren.filter((f) => f.name.toLocaleLowerCase(locale).includes(needle!)) : NO_FOLDERS;
  const known = fileId ? (content?.files.find((f) => f.id === fileId) ?? hits.find((f) => f.id === fileId) ?? findCachedFile(projectId, fileId) ?? null) : null;
  // Etappe C: Einstieg über `?datei=` ohne Ordner (Benachrichtigung, Abnahme) – Datei direkt laden
  const direct = useFile(projectId, fileId, !!fileId && !known && !!content);
  const previewed = known ?? direct.data ?? null;

  const hereName = path.at(-1)?.name ?? t('tools.files');
  // ADR 0228: Im Bereich ohne geöffneten Ordner landen Dateien im Ordner des Bereichs („24. Nov“) – sonst gehörten sie
  // zu „Allgemein“ und verschwänden aus der Ansicht. Den Ordner gibt es höchstens einmal je Bereich; er entsteht beim
  // ersten Hochladen. Danach öffnet die Ansicht ihn, damit man die Dateien sieht.
  const homeArea = folderId === null && mode === 'ablage' ? newAreaId(areaFilter) : null;
  const uploadHere = (list: File[]) => {
    if (!homeArea) return uploadFiles(projectId, folderId, list, undefined, { folderName: hereName });
    const name = areas.find((a) => a.id === homeArea)?.name ?? t('tools.files');
    const own = folders.find((f) => f.parentId === null && f.areaId === homeArea && f.name === name && !f.id.startsWith('tmp-'));
    const into = (f: { id: string; name: string }) => {
      uploadFiles(projectId, f.id, list, undefined, { folderName: f.name });
      goFolder(f.id);
    };
    if (own) return into(own);
    void createFolderNow(projectId, name, null, homeArea)
      .then((f) => (toast(t('files.areaFolderCreated', { name: f.name })), into(f)))
      .catch((e) => toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' }));
  };
  const uploadHereRef = useRef(uploadHere);
  const createTextHere = async (format: 'txt' | 'md' | 'link' | 'drive') => {
    try {
      let target = folderId;
      if (homeArea) {
        const name = areas.find(a => a.id === homeArea)?.name ?? t('tools.files');
        const own = folders.find(f => f.parentId === null && f.areaId === homeArea && f.name === name && !f.id.startsWith('tmp-'));
        const folder = own ?? await createFolderNow(projectId, name, null, homeArea);
        target = folder.id;
        goFolder(folder.id);
      }
      if (format === 'link') setNewLink({ folderId: target });
      else if (format === 'drive') setDrivePick({ folderId: target });
      else setNewText({ format, folderId: target });
    } catch (e) { toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' }); }
  };
  uploadHereRef.current = uploadHere;
  // 0.201.0: „Ansicht exportieren“ – Ordner und Dateien, wie sie gerade angezeigt werden (Ordner, Suche, Filter, Sortierung)
  useExportSource(mode === 'ablage' ? async () => {
    const m = await import('../export/taskExport.js');
    const who = (id: string | null) => (id ? (snapshot.members.find((x) => x.userId === id)?.name ?? snapshot.formerMembers.find((x) => x.userId === id)?.name ?? '') : '');
    const size = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toLocaleString(locale, { maximumFractionDigits: 0 })} KB` : `${(b / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`);
    const withPath = looseFiles.some((f) => f.path?.length);
    const columns = [{ label: t('export.colName'), width: 40 }, { label: t('export.colKind'), width: 14 }, ...(withPath ? [{ label: t('export.colPath'), width: 30 }] : []), { label: t('export.colSize'), width: 10, align: 'right' as const }, { label: t('export.colVersion'), width: 8, align: 'right' as const }, { label: t('export.colBy'), width: 22 }, { label: t('export.colChanged'), width: 12, nowrap: true }];
    const rows = [
      ...children.map((f) => [f.name, t('export.folder'), ...(withPath ? [''] : []), '', '', '', '']),
      ...looseFiles.map((f) => [f.name, (f.name.includes('.') ? f.name.split('.').pop()!.toUpperCase() : f.mime), ...(withPath ? [(f.path ?? []).join(' / ')] : []), size(f.size), String(f.versionNumber), who(f.uploaderId), m.day(f.versionAt ?? f.updatedAt)]),
    ];
    const scope = [m.areaScopeText(areas, areaFilter), t('export.scopeFolder', { path: [t('tools.files'), ...path.map((f) => f.name)].join(' / ') }), filters.suche ? t('export.scopeSearch', { q: filters.suche }) : null, narrowing({ ...filters, suche: undefined }) ? t('export.scopeFiltered') : null].filter((x): x is string => !!x);
    return { title: t('tools.files'), scope, columns, groups: [{ rows }], file: `${t('tools.files')} ${hereName}` };
  } : null);
  const targetOf = (e: DragEvent): DropTarget => {
    const el = (e.target as Element | null)?.closest?.('[data-folder-id],[data-file-id]');
    const fid = el?.getAttribute('data-folder-id');
    if (fid && !fid.startsWith('tmp-')) return { kind: 'folder', id: fid, name: folders.find((f) => f.id === fid)?.name ?? '' };
    const file = el?.getAttribute('data-file-id');
    // Eine einzelne Datei auf einer Datei: ausdrücklich „als neue Fassung“ (mehrere: in den Ordner)
    if (file && e.dataTransfer.items.length === 1 && !file.startsWith('tmp-')) return { kind: 'file', id: file, name: looseFiles.find((f) => f.id === file)?.name ?? '' };
    return { kind: 'here', id: folderId, name: hereName };
  };
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length || mode !== 'ablage' || !rights.edit) return;
    e.preventDefault();
    const target = targetOf(e);
    setDragging(null);
    const list = [...e.dataTransfer.files];
    if (target.kind === 'file') uploadFiles(projectId, folderId, list.slice(0, 1), target.id);
    else if (target.kind === 'folder') uploadFiles(projectId, target.id, list, undefined, { folderName: target.name });
    else uploadHere(list);
  };

  return (<FileFolderDrag project={snapshot.project} folders={folders} areas={areas} enabled={mode==='ablage'&&rights.edit&&!rights.guest&&!selecting}>
    <div
      className={`relative min-h-[60vh] space-y-3 rounded-xl ${dragging?.kind === 'here' ? 'outline-2 outline-dashed outline-[var(--color-accent)]' : ''}`}
      onDragOver={(e) => {
        if (mode === 'ablage' && rights.edit && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          const next = targetOf(e);
          setDragging((old) => (old && old.kind === next.kind && old.id === next.id ? old : next));
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(null);
      }}
      onDrop={onDrop}
    >
      {/* AF21: das Ziel in Worten, früh genug und nur während des Ziehens */}
      {dragging && (
        <p role="status" data-drop-label="" className="sticky top-2 z-20 mx-auto w-fit rounded-full bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-on-accent shadow-lg">
          {dragging.kind === 'file' ? t('files.dropVersion', { name: dragging.name }) : t('files.dropInto', { folder: dragging.name })}
        </p>
      )}
      <div className="section-toolbar tool-header" data-files-header="">
        <nav aria-label={t('files.path')} className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-sm">
          <FolderDropFrame folder={null} inline><button type="button" onClick={() => (mode === 'ablage' ? goFolder(null) : go({}))} className="min-h-11 rounded-lg px-2 py-1 font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800">
            {t('tools.files')}
          </button></FolderDropFrame>
          {mode !== 'ablage' && (
            <>
              <ChevronRight className="size-4 text-zinc-400" aria-hidden />
              <span className="px-2 font-semibold">{mode === 'papierkorb' ? t('files.trash') : t('files.fromTasks')}</span>
            </>
          )}
          {path.map((f) => (
            <span key={f.id} className="flex items-center gap-0.5">
              <ChevronRight className="size-4 text-zinc-400" aria-hidden />
              <FolderDropFrame folder={f} inline><button type="button" onClick={() => goFolder(f.id)} aria-current={f.id === folderId ? 'page' : undefined} className="min-h-11 max-w-48 truncate rounded-lg px-2 py-1 font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800">
                {f.name}
              </button></FolderDropFrame>
            </span>
          ))}
          {/* ADR 0232: Ordner aus einem Unterbereich – woher er stammt */}
          {mode === 'ablage' && path[0] && <AreaOriginChip areaId={path[0].areaId} className="ml-1" />}
        </nav>
        {mode === 'ablage' && <ExportButton />}
        {mode === 'ablage' && rights.edit && (
          <>
            <Button variant="ghost" onClick={() => setAddingFolder(true)}>
              <FolderPlus className="size-4" aria-hidden /> {t('files.newFolder')}
            </Button>
            <Button variant="primary" onClick={() => input.current?.click()}>
              <Upload className="size-4" aria-hidden /> {t('files.upload')}
            </Button>
            <Menu text label={t('textFile.new')} trigger={<span className="inline-flex items-center gap-2"><Plus className="size-4" aria-hidden />{t('textFile.create')}</span>}>
              <MenuItem onSelect={() => void createTextHere('txt')}>{t('textFile.txt')}</MenuItem>
              <MenuItem onSelect={() => void createTextHere('md')}>{t('textFile.md')}</MenuItem>
              <MenuItem onSelect={() => void createTextHere('link')}>{t('fileLink.menu')}</MenuItem>
              {drives.data?.allowed && (drives.data.accounts.length > 0 || drives.data.connectable.length > 0) && <MenuItem onSelect={() => void createTextHere('drive')}>{t('drives.menu')}</MenuItem>}
              <MenuItem onSelect={() => setInspections(true)}>{t('insp.menu')}</MenuItem>
            </Menu>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              aria-label={t('files.upload')}
              onChange={(e) => {
                if (e.target.files?.length) uploadHere([...e.target.files]);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>

      {mode === 'ablage' && (
        <div className="space-y-2">
          <FileToolbar
            projectId={projectId}
            filters={filters}
            set={setFilters}
            sort={sort}
            setSort={setSort}
            folderName={hereName}
            result={fq.isPlaceholderData ? undefined : result}
            members={snapshot.members}
            onFilterOpen={() => setCountsWanted(true)}
            extra={
              <>
                {mode === 'ablage' && (
                  <button
                    type="button"
                    onClick={() => (selecting || sel.size ? (setSelecting(false), setSel(new Set())) : setSelecting(true))}
                    aria-pressed={selecting || sel.size > 0}
                    aria-label={t('fsel.start')}
                    title={t('fsel.start')}
                    className={`grid size-11 shrink-0 place-items-center rounded-lg border ${selecting || sel.size ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 text-[var(--color-accent-text)]' : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}
                    data-fsel-start=""
                  >
                    <ListChecks className="size-4" aria-hidden />
                  </button>
                )}
                {filters.layout === 'raster' && <GridSizeSlider size={gridSize} onChange={setGridSize} />}
                <LayoutSwitch layout={filters.layout === 'raster' ? 'raster' : 'liste'} onChange={(l) => setFilters({ layout: l === 'raster' ? 'raster' : undefined })} />
                <ViewsMenu projectId={projectId} current={stateOf(filters, sort, folderId)} onOpen={openView} />
              </>
            }
          />
          <FilterChips projectId={projectId} filters={filters} set={setFilters} result={fq.isPlaceholderData ? undefined : result} members={snapshot.members} />
        </div>
      )}

      {mode === 'ablage' && rights.edit && addingFolder && (
        <div className="flex items-center gap-2 px-2 py-1" data-folder-create="">
          <Folder className="size-5 text-[var(--color-accent-text)]" aria-hidden />
          <InlineName
            value=""
            label={t('files.folderName')}
            onDone={(name) => {
              setAddingFolder(false);
              if (name) createFolder(projectId, name, folderId, folderId ? null : newAreaId(areaFilter));
            }}
          />
        </div>
      )}

      {uploads.length > 0 && (
        <ul className="space-y-1" aria-label={t('files.uploads')}>
          {uploads.map((u) => (
            <li key={u.key} className="flex items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-900">
              <span className="min-w-0 flex-1 truncate">{u.file.name}</span>
              {u.state === 'uploading' ? (
                <span className="text-xs text-zinc-500">{u.percent} %</span>
              ) : u.state === 'queued' ? (
                <>
                  <span className="text-xs text-zinc-500">{t('files.uploadQueued')}</span>
                  <button type="button" aria-label={t('common.cancel')} onClick={() => dismissUpload(u.key)} className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <X className="size-4" aria-hidden />
                  </button>
                </>
              ) : u.state === 'ask' ? (
                <span className="flex flex-wrap items-center justify-end gap-1" role="group" aria-label={t('files.sameName', { name: u.file.name, n: u.existing?.versionNumber ?? 1 })}>
                  <span className="text-xs text-amber-800 dark:text-amber-300">{t('files.sameName', { name: u.existing?.name ?? u.file.name, n: u.existing?.versionNumber ?? 1 })}</span>
                  <Button variant="secondary" onClick={() => answerUpload(u.key, 'version')}>
                    {t('files.asVersion')}
                  </Button>
                  <Button variant="ghost" onClick={() => answerUpload(u.key, 'new')}>
                    {t('files.asNew')}
                  </Button>
                  <button type="button" aria-label={t('common.cancel')} onClick={() => answerUpload(u.key, 'cancel')} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <X className="size-4" aria-hidden />
                  </button>
                </span>
              ) : (
                <>
                  <span className="text-xs text-red-700 dark:text-red-400">{u.error}</span>
                  <Button variant="ghost" onClick={() => retryUpload(u.key)}>
                    {t('common.retry')}
                  </Button>
                  <button type="button" aria-label={t('files.dismiss')} onClick={() => dismissUpload(u.key)} className="grid size-9 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <X className="size-4" aria-hidden />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {q.isError && !q.data && <Notice kind="error">{t('files.folderGone')}</Notice>}
      {(q.isRefetchError || fq.isRefetchError) && <StaleNotice onRetry={() => void Promise.all([q.refetch(), fq.refetch()])} />}
      {/* ADR 0246: shown files at a glance – hideable */}
      {mode === 'ablage' && content && !(isSearch && !fqData) && <FileInsights files={looseFiles} />}
      {mode === 'papierkorb' ? (
        <TrashList projectId={projectId} />
      ) : mode === 'aufgaben' ? (
        <AttachmentList projectId={projectId} onOpenTask={onOpenTask} />
      ) : !content || (isSearch && !fqData) ? (
        fq.isError ? (
          <LoadError text={t('files.folderGone')} onRetry={() => void fq.refetch()} />
        ) : (
          <Loading>
            <ListSkeleton withInput={false} />
          </Loading>
        )
      ) : (
        <>
          {isSearch && result && (
            <p className="text-sm text-zinc-600 dark:text-zinc-400" role="status" data-files-hits={result.total}>
              {t('fileOrder.hits', { n: result.total })} · {filters.umfang === 'projekt' ? t('fileOrder.scopeProject') : t('fileOrder.scopeFolder', { name: hereName })}
            </p>
          )}
          {filters.layout === 'raster' && (
            <FileGrid projectId={projectId} allFolders={folders} size={gridSize} folders={children} files={looseFiles} tags={tags} onOpenFolder={(id) => goFolder(id)} onOpenFile={(f) => (selecting || sel.size ? toggleSel(f.id) : openFile(f))} selected={selecting || sel.size ? sel : undefined} />
          )}
          {/* 0.158 (ADR 0164, T06): alte Treffer bleiben stehen, sind aber klar als „wird aktualisiert“ gekennzeichnet */}
          {updating && (
            <p role="status" className="text-xs text-zinc-500" data-files-updating="">
              {t('load.updating')}
            </p>
          )}
          <ul
            ref={list}
            hidden={filters.layout === 'raster'}
            aria-busy={updating || undefined}
            className={`divide-y divide-zinc-100 transition-opacity dark:divide-zinc-800 ${updating ? 'opacity-60' : ''}`}
            aria-label={isSearch ? t('fileOrder.results') : t('files.content')}
            data-files-list={isSearch ? 'hits' : 'folder'}
          >
            {!isSearch && folderId === null && content.attachmentCount > 0 && (
              <li>
                <button type="button" onClick={() => go({ ablage: 'aufgaben' })} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900">
                  <Paperclip className="size-5 text-zinc-500" aria-hidden />
                  <span className="flex-1 font-medium">{t('files.fromTasks')}</span>
                  <span className="text-xs text-zinc-500">{content.attachmentCount}</span>
                </button>
              </li>
            )}
            {children.map((f) => (
              <FolderRow key={f.id} projectId={projectId} folder={f} folders={folders} areas={areas} onOpen={() => goFolder(f.id)} dropTarget={dragging?.kind === 'folder' && dragging.id === f.id} />
            ))}
            {looseFiles.map((f) => (
              <FileRow
                key={f.id}
                file={f}
                date={shownDate(f, sort, filters)}
                path={f.path ? f.path.join(' › ') || t('fileOrder.inRoot') : undefined}
                tags={tags}
                selecting={selecting || sel.size > 0}
                selected={sel.has(f.id)}
                onToggle={() => toggleSel(f.id)}
                folders={folders}
                snapshot={snapshot}
                onOpen={() => openFile(f)} onLink={() => setLinking(f)} onOpenTask={onOpenTask} dropTarget={dragging?.kind === 'file' && dragging.id === f.id} />
            ))}
          </ul>
          {isSearch && result && hits.length < result.total && (
            <Button variant="ghost" onClick={() => void fq.fetchNextPage()} busy={fq.isFetchingNextPage} data-files-more="">
              {t('fileOrder.more', { n: result.total - hits.length })}
            </Button>
          )}
          {/* 0.149: 0 Treffer ist ein Filterzustand mit Rückweg – kein leerer Ordner */}
          {isSearch && !children.length && !looseFiles.length && (
            <div className="space-y-3 rounded-xl border border-dashed border-zinc-300 p-6 text-center dark:border-zinc-700" data-files-no-hits="">
              <p className="font-medium">{t('fileOrder.noHits')}</p>
              <p className="text-sm text-zinc-500">{t('fileOrder.noHitsHint')}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={() => setFilters(resetPatch(filters, true))}>
                  {t('fileOrder.resetAll')}
                </Button>
                {filters.umfang !== 'projekt' && (
                  <Button variant="ghost" onClick={() => setFilters({ umfang: 'projekt' })}>
                    {t('fileOrder.searchProject')}
                  </Button>
                )}
              </div>
            </div>
          )}
          {!isSearch && folderId === null && areaFiles === NO_FILES && (children.length > 0 || addingFolder) && <p className="mt-2 text-xs text-zinc-500">{t('areas.filesHint')}</p>}
          {!isSearch && !children.length && !looseFiles.length && !addingFolder && (
            <EmptyState data-files-empty="">{folderId ? t('files.emptyFolder') : areaFiles === NO_FILES && areaFilter !== 'alle' ? t('areas.filesHint') : touchOnly() ? t('files.emptyTouch') : t('files.empty')}</EmptyState>
          )}
          {sel.size > 0 && (
            <SelectionBar
              projectId={projectId}
              selected={looseFiles.filter((f) => sel.has(f.id))}
              visible={looseFiles.filter((f) => !f.id.startsWith('tmp-')).length}
              updating={updating}
              folderOptions={(current) => folderOptions(folders, current ?? null)}
              onSelectAll={() => setSel(new Set(looseFiles.filter((f) => !f.id.startsWith('tmp-')).map((f) => f.id)))}
              onClear={() => (setSel(new Set()), setSelecting(false))}
            />
          )}
          {!isSearch && content.trashCount > 0 && rights.remove && (
            <Button variant="ghost" className="text-zinc-500" onClick={() => go({ ablage: 'papierkorb' })}>
              <Trash2 className="size-4" aria-hidden /> {t('files.trashCount', { n: content.trashCount })}
            </Button>
          )}
        </>
      )}

      {drivePick && <Suspense fallback={null}><DrivePicker projectId={projectId} folderId={drivePick.folderId} onClose={() => setDrivePick(null)} /></Suspense>}
      {newLink && <Suspense fallback={null}><WebLinkSheet projectId={projectId} folderId={newLink.folderId} onClose={() => setNewLink(null)} onSaved={openFile} /></Suspense>}
      {inspections && <Suspense fallback={null}><InspectionsSheet projectId={projectId} folderId={folderId} lists={snapshot.lists} canWrite={rights.edit} onClose={() => setInspections(false)} onOpenFile={(id, folder) => (setInspections(false), go({ ordner: folder, ablage: 'ablage', datei: id }))} /></Suspense>}
      {newText && <Suspense fallback={null}><TextFileEditor projectId={projectId} folderId={newText.folderId} format={newText.format} onClose={() => setNewText(null)} onSaved={openFile} /></Suspense>}
      <FilePreview
        file={previewed}
        areaId={folderArea(byId, previewed?.folderId ?? null)}
        members={snapshot.members}
        // AF21: Weiter/Zurück in derselben angezeigten Sammlung (Reihenfolge, Ordner und Filter bleiben)
        siblings={mode === 'ablage' ? looseFiles : NO_FILES}
        onNavigate={openFile}
        onOpenTask={onOpenTask}
        onClose={() => {
          const id = previewed?.id;
          go({ ordner: folderId, ablage: mode });
          // zurück an die vorherige Position
          if (id) setTimeout(() => document.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(id)}"] button`)?.focus(), 80);
        }}
      />
      {/* Nachprüfung: ein Weg „Verknüpfen“ für alle Inhalte – auch Datei ↔ Aufgabe */}
      {linking && <LinkSheet projectId={projectId} self={{ kind: 'file', id: linking.id }} onClose={() => setLinking(null)} />}
    </div></FileFolderDrag>
  );
}

type DropTarget = { kind: 'here'; id: string | null; name: string } | { kind: 'folder' | 'file'; id: string; name: string };

const NO_FOLDERS: FolderDto[] = [];
const NO_FILES: FileDto[] = [];
const NO_AREAS: AreaDto[] = [];

function fileIcon(mime: string) {
  if (mime === 'application/internet-shortcut') return Link2;
  if (mime.startsWith('image/')) return FileImage;
  if (mime === 'application/pdf' || mime.startsWith('text/')) return FileText;
  return FileIcon;
}

/** Ordnerbaum als flache Liste mit Einrückung (für „Verschieben nach …“); ohne `exclude` und seine Unterordner */
const ROOT = '__root__';
/** 0.150: Ordnerbaum als Optionen für den durchsuchbaren Zielwähler; ohne `exclude` und seine Unterordner */
function folderOptions(folders: FolderDto[], current: string | null, exclude?: string): TargetOption[] {
  const out: TargetOption[] = [{ id: ROOT, label: t('files.rootFolder'), depth: 0, current: current === null }];
  const walk = (parent: string | null, depth: number, path: string[]) => {
    for (const f of folders.filter((x) => x.parentId === parent)) {
      if (f.id === exclude || f.id.startsWith('tmp-')) continue;
      out.push({ id: f.id, label: f.name, depth, hint: path.join(' › ') || t('files.rootFolder'), current: f.id === current });
      walk(f.id, depth + 1, [...path, f.name]);
    }
  };
  walk(null, 1, []);
  return out;
}
const folderName = (folders: FolderDto[], id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? '') : t('files.rootFolder'));

function FolderRow({ projectId, folder, folders, areas, onOpen, dropTarget }: { projectId: string; folder: FolderDto; folders: FolderDto[]; areas: AreaDto[]; onOpen: () => void; dropTarget?: boolean }) {
  const rights = useRights();
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [sharing,setSharing]=useState(false);
  const drag = useContentDrag({ kind: 'folder', projectId, item: folder }, !editing);
  const drop=useFolderDrop(folder),moves=useFolderMoves();
  const pending = folder.id.startsWith('tmp-');
  return (
    <li ref={node=>{drag.setNodeRef(node);drop.setNodeRef(node);}} onDragStart={e=>e.preventDefault()} data-folder-drop-target={folder.id} data-folder-drop-valid={drop.valid||undefined} data-folder-drop-over={drop.isOver&&drop.valid||undefined} className={`${drop.className} flex items-center gap-2 rounded-lg px-2 ${dropTarget ? 'bg-[var(--color-accent)]/15 ring-2 ring-[var(--color-accent)]' : ''}`} data-folder-id={folder.id} data-drop-here={dropTarget || undefined}>
      <Folder className="size-5 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
      {editing ? (
        <InlineName
          value={folder.name}
          label={t('files.renameLabel', { name: folder.name })}
          onDone={(name) => {
            setEditing(false);
            if (name && name !== folder.name) renameFolder(projectId, folder, name);
          }}
        />
      ) : (
        <button type="button" {...drag.listeners} disabled={pending} onClick={onOpen} className="min-h-12 min-w-0 flex-1 truncate text-left font-medium">
          {folder.name}
        </button>
      )}
      {!folder.parentId && <AreaOriginChip areaId={folder.areaId} />}
      {!pending && (
        <Menu label={t('files.folderMenu', { name: folder.name })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
          {() => (
            // 0.150 (ADR 0152): 1 Öffnen/Bearbeiten · 2 Organisieren · 5 Entfernen
            <MenuGroups
              groups={[
                {
                  key: 'open',
                  items: (
                    <>
                      <MenuItem onSelect={onOpen}>
                        <FolderOpen className="size-4" aria-hidden /> {t('files.open')}
                      </MenuItem>
                      {rights.edit && (
                        <MenuItem onSelect={() => setTimeout(() => setEditing(true), 0)}>
                          <Pencil className="size-4" aria-hidden /> {t('files.rename')}
                        </MenuItem>
                      )}
                    </>
                  ),
                },
                {
                  key: 'share',
                  items: moves&&mayShare(moves.project)&&<MenuItem onSelect={()=>setTimeout(()=>setSharing(true),0)}><Link2 className="size-4"/>{t('share.menu')}</MenuItem>,
                },
                {
                  key: 'organize',
                  items: (
                    <>
                      {rights.edit && !rights.guest && (
                        <MenuItem onSelect={() => setTimeout(() => setMoving(true), 0)} data-menu-action="move">
                          <FolderInput className="size-4" aria-hidden /> {t('menu.moveTo')}
                        </MenuItem>
                      )}
                      <ContentAreaMenuItem content={{ kind: 'folder', projectId, item: folder }} />
                    </>
                  ),
                },
                {
                  key: 'remove',
                  items: rights.remove && (
                    <MenuItem onSelect={() => dissolveFolder(projectId, folder)}>
                      <FolderMinus className="size-4" aria-hidden /> {t('files.dissolve')}
                    </MenuItem>
                  ),
                },
              ]}
            />
          )}
        </Menu>
      )}
      {sharing&&moves&&<ShareDialog open onClose={()=>setSharing(false)} project={moves.project} kind="folder" targetId={folder.id} title={folder.name}/>}
      {moving && (
        <TargetPicker
          title={t('files.moveFolderTitle', { name: folder.name })}
          options={folderOptions(folders, folder.parentId, folder.id)}
          onPick={(id) => moves?.pick({kind:'folder',projectId,item:folder},id === ROOT ? null : id)}
          onClose={() => setMoving(false)}
        />
      )}
    </li>
  );
}

function FileRow({
  file,
  date,
  path,
  tags,
  selecting,
  selected,
  onToggle,
  folders,
  snapshot,
  onOpen,
  onLink,
  onOpenTask,
  dropTarget,
}: {
  file: FileDto;
  /** 0.149: Datum passend zur Sortierung bzw. zum Datumsfilter */
  date?: { at: string; label: string };
  /** 0.149: Pfad bei der Projektsuche */
  path?: string;
  /** 0.152: Tags des Projekts (für Namen/Farben) */
  tags?: FileTagDto[];
  /** 0.153: Auswahl */
  selecting?: boolean;
  selected?: boolean;
  onToggle?: () => void;
  folders: FolderDto[];
  snapshot: ProjectSnapshotDto;
  onOpen: () => void;
  onLink: () => void;
  onOpenTask: (id: string) => void;
  dropTarget?: boolean;
}) {
  const rights = useRights();
  const isPinned = usePinned(snapshot.project.id, !rights.guest && snapshot.project.tools.includes('overview'));
  const [editing, setEditing] = useState(false);
  const Icon = fileIcon(file.mime);
  const titles = useTaskTitles(snapshot.project.id);
  const [sharing, setSharing] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [moving, setMoving] = useState(false);
  const [tagging, setTagging] = useState(false);
  const drag = useContentDrag({ kind: 'file', projectId: file.projectId, item: file, areaId: folderArea(new Map(folders.map(f => [f.id, f])), file.folderId) }, !selecting && !editing);
  const moves=useFolderMoves();
  return (
    <li ref={drag.setNodeRef}
      className={`group flex items-center gap-2 rounded-lg px-2 ${dropTarget ? 'bg-[var(--color-accent)]/15 ring-2 ring-[var(--color-accent)]' : selected ? 'bg-[var(--color-accent)]/10 ring-1 ring-[var(--color-accent)]/40' : ''}`}
      data-file-id={file.id}
      data-drop-here={dropTarget || undefined}
      data-selected={selected || undefined}
      aria-label={file.name}
    >
      {/* 0.153: Haken bei Zeigen/Fokus, im Auswahlmodus immer – am Handy nur im Auswahlmodus, dann 44 px */}
      {onToggle && !file.id.startsWith('tmp-') && (
        <label className={`-ml-2 grid size-11 shrink-0 cursor-pointer place-items-center ${selecting ? '' : 'pointer-coarse:hidden pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-within:opacity-100'}`}>
          <input type="checkbox" checked={!!selected} onChange={onToggle} aria-label={t('fsel.select', { name: file.name })} className="size-5 accent-[var(--color-accent)]" data-fsel-check="" />
        </label>
      )}
      {sharing && <ShareDialog open onClose={() => setSharing(false)} project={snapshot.project} kind="file" targetId={file.id} title={file.name} />}
      {transferring && <FileTransferSheet projectId={snapshot.project.id} file={file} onClose={() => setTransferring(false)} />}
      <Icon className="size-5 shrink-0 text-zinc-500" aria-hidden />
      {/* Etappe D: die ganze Fläche (Name und Angaben) öffnet die Vorschau – nicht nur die 24 px hohe Namenszeile */}
      <div {...drag.listeners}
        className={`min-w-0 flex-1 py-2 ${editing ? '' : 'cursor-pointer'}`}
        onClick={(e) => {
          if (editing || (e.target as HTMLElement).closest('button, a, input')) return;
          onOpen();
        }}
      >
        {editing ? (
          <InlineName
            value={file.name}
            label={t('files.renameLabel', { name: file.name })}
            onDone={(name) => {
              setEditing(false);
              if (name && name !== file.name) renameFile(file, name);
            }}
          />
        ) : (
          <button type="button" onClick={onOpen} className="block min-h-8 max-w-full truncate py-1 text-left">
            {file.name}
          </button>
        )}
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
          {file.remote ? <span className="inline-flex items-center gap-1" data-file-remote={file.remote.kind}><Cloud className="size-3" aria-hidden />{file.remote.serviceName}{file.remote.size !== null ? ` · ${formatBytes(file.remote.size)}` : ''}</span> : file.link ? <span className="max-w-60 truncate" data-file-link-host="">{hostOf(file.link)}</span> : <span>{formatBytes(file.size)}</span>}
          {/* ADR 0318: unreachable link (only shown when the instance checks links) */}
          {file.linkCheck && !file.linkCheck.ok && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/40 dark:text-red-300" title={t(`linkCheck.reason.${file.linkCheck.reason ?? 'error'}`)} data-file-link-broken="">{t('linkCheck.badge')}</span>}
          {file.versionCount > 1 && <span>{t('files.versionOf', { n: file.versionNumber })}</span>}
          {path !== undefined && (
            <span className="flex max-w-60 items-center gap-1 truncate" data-file-path={path}>
              <Folder className="size-3 shrink-0" aria-hidden />
              <span className="sr-only">{t('fileOrder.inFolder', { path })}</span>
              <span aria-hidden className="truncate">
                {path}
              </span>
            </span>
          )}
          <span data-file-date={date?.label ?? ''}>
            {date && date.label !== t('fileOrder.dateLabel.updated') ? `${date.label} ` : ''}
            {formatWhen(date?.at ?? file.updatedAt)}
          </span>
          <TagChips ids={file.tagIds} tags={tags} />
          {/* W08: Arbeitsstand an der Zeile – offene Rückmeldungen, Abnahme, für mich neu */}
          {file.unread && (
            <span data-file-new="" className="rounded-full bg-[var(--color-accent)] px-2 text-[11px] font-medium text-white">
              {t('fileWork.new')}
            </span>
          )}
          {file.openComments > 0 && (
            <span data-file-open-comments={file.openComments} className="flex items-center gap-0.5 text-amber-800 dark:text-amber-200" title={t('fileWork.open', { n: file.openComments })}>
              <MessageSquare className="size-3" aria-hidden /> <span aria-hidden>{file.openComments}</span>
              <span className="sr-only">{t('fileWork.open', { n: file.openComments })}</span>
            </span>
          )}
          {file.approval && <ApprovalBadge approval={file.approval} current={file.versionNumber} />}
          {file.taskIds.map((id) => (
            <button key={id} type="button" onClick={() => onOpenTask(id)} className="flex max-w-40 items-center gap-0.5 truncate rounded px-1 text-[var(--color-accent-text)] hover:underline">
              <ListTodo className="size-3" aria-hidden /> {titles.get(id) ?? t('files.linkedTask')}
            </button>
          ))}
        </span>
      </div>
      <Menu label={t('files.fileMenu', { name: file.name })} trigger={<MoreHorizontal className="size-5" aria-hidden />}>
        {() => (
          // 0.150 (ADR 0152): 1 Öffnen/Bearbeiten · 2 Organisieren · 3 Zusammenarbeiten · 4 Weiterverwenden · 5 Entfernen
          <MenuGroups
            groups={[
              {
                key: 'open',
                items: (
                  <>
                    <MenuItem onSelect={onOpen}>
                      <Eye className="size-4" aria-hidden /> {t('files.preview')}
                    </MenuItem>
                    {rights.edit && (
                      <MenuItem onSelect={() => setTimeout(() => setEditing(true), 0)}>
                        <Pencil className="size-4" aria-hidden /> {t('files.rename')}
                      </MenuItem>
                    )}
                  </>
                ),
              },
              {
                key: 'organize',
                items: rights.edit && (
                  <>
                    <ContentAreaMenuItem content={{ kind: 'file', projectId: file.projectId, item: file, areaId: folderArea(new Map(folders.map(f => [f.id, f])), file.folderId) }} />
                    {!rights.guest && <MenuItem onSelect={() => setTimeout(() => setMoving(true), 0)} data-menu-action="move">
                      <FolderInput className="size-4" aria-hidden /> {t('menu.moveTo')}
                    </MenuItem>}
                    <MenuItem onSelect={() => setTimeout(() => setTagging(true), 0)} data-menu-action="tags">
                      <TagIcon className="size-4" aria-hidden /> {t('tags.menu')}
                    </MenuItem>
                    {!rights.guest && (
                      <MenuItem onSelect={() => setTimeout(() => setTransferring(true), 0)}>
                        <ArrowRightLeft className="size-4" aria-hidden /> {t('fileTransfer.menu')}
                      </MenuItem>
                    )}
                  </>
                ),
              },
              {
                key: 'collaborate',
                items: (
                  <>
                    {rights.edit && (
                      <MenuItem onSelect={() => setTimeout(onLink, 0)}>
                        <Link className="size-4" aria-hidden /> {t('files.link')}
                      </MenuItem>
                    )}
                    {/* P20: Datei per Link teilen */}
                    {mayShare(snapshot.project) && (
                      <MenuItem onSelect={() => setTimeout(() => setSharing(true), 0)}>
                        <Link2 className="size-4" aria-hidden /> {t('share.menu')}
                      </MenuItem>
                    )}
                    {snapshot.project.tools.includes('overview') && !rights.guest && (
                      <MenuItem onSelect={() => setItemPinned(snapshot.project.id, 'file', file.id, file.name, !isPinned('file', file.id))}>
                        <Pin className="size-4" aria-hidden /> {isPinned('file', file.id) ? t('pin.off') : t('pin.on')}
                      </MenuItem>
                    )}
                  </>
                ),
              },
              {
                key: 'reuse',
                items: (
                  <MenuItem onSelect={() => window.open(downloadUrl(file), '_self')}>
                    <Download className="size-4" aria-hidden /> {t('files.download')}
                  </MenuItem>
                ),
              },
              {
                key: 'remove',
                items: rights.remove && (
                  <MenuItem
                    danger
                    onSelect={() => {
                      // Fokus auf den nächsten sinnvollen Eintrag statt ins Leere
                      const row = document.querySelector(`[data-file-id="${CSS.escape(file.id)}"]`);
                      const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>('button');
                      trashFile(file);
                      setTimeout(() => next?.focus(), 60);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden /> {t('files.delete')}
                  </MenuItem>
                ),
              },
            ]}
          />
        )}
      </Menu>
      {tagging && <TagSheet projectId={snapshot.project.id} files={[file]} onClose={() => setTagging(false)} />}
      {moving && (
        <TargetPicker
          title={t('files.moveFileTitle', { name: file.name })}
          options={folderOptions(folders, file.folderId)}
          onPick={(id) => moves?.pick({kind:'file',projectId:file.projectId,item:file,areaId:folderArea(new Map(folders.map(f=>[f.id,f])),file.folderId)},id === ROOT ? null : id)}
          onClose={() => setMoving(false)}
        />
      )}
    </li>
  );
}

/** Titel geladener Aufgaben (für Verknüpfungen) – ohne zusätzliche Anfrage, wenn die Liste schon geladen ist */
function useTaskTitles(projectId: string): Map<string, string> {
  const open = useTasks(projectId, 'open');
  const done = useTasks(projectId, 'done');
  return useMemo(() => {
    const m = new Map<string, string>();
    for (const d of [open.data, done.data]) for (const p of d?.pages ?? []) for (const x of p.items) m.set(x.id, x.title);
    return m;
  }, [open.data, done.data]);
}

function TrashList({ projectId }: { projectId: string }) {
  const rights = useRights();
  const q = useFileTrash(projectId, true);
  const items = q.data?.items ?? [];
  if (q.isPending)
    return (
      <Loading>
        <ListSkeleton withInput={false} rows={4} />
      </Loading>
    );
  return (
    <div className="space-y-2">
      <p className="text-sm text-zinc-500">{t('files.trashHint')}</p>
      {!items.length && <p className="text-sm text-zinc-500">{t('files.trashEmpty')}</p>}
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {items.map((f) => (
          <li key={f.id} className="flex items-center gap-2 px-2 py-2" aria-label={f.name}>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{f.name}</span>
              <span className="text-xs text-zinc-500">{t('files.deletedAt', { when: formatWhen(f.deletedAt!) })}</span>
            </span>
            {rights.remove && (
              <Button variant="ghost" onClick={() => restoreFile(f)}>
                <RotateCcw className="size-4" aria-hidden /> {t('files.restore')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AttachmentList({ projectId, onOpenTask }: { projectId: string; onOpenTask: (id: string) => void }) {
  const q = useFileAttachments(projectId, true);
  const items = q.data?.items ?? [];
  if (q.isPending)
    return (
      <Loading>
        <ListSkeleton withInput={false} rows={4} />
      </Loading>
    );
  return (
    <div className="space-y-2">
      <p className="text-sm text-zinc-500">{t('files.fromTasksHint')}</p>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {items.map((a) => (
          <li key={a.id} className="flex items-center gap-2 px-2 py-2" aria-label={a.name}>
            <Paperclip className="size-4 shrink-0 text-zinc-500" aria-hidden />
            <span className="min-w-0 flex-1">
              <a href={`/api/attachments/${a.id}`} className="block truncate hover:underline">
                {a.name}
              </a>
              <span className="text-xs text-zinc-500">{formatBytes(a.size)} · {formatWhen(a.createdAt)}</span>
            </span>
            <button type="button" onClick={() => onOpenTask(a.taskId)} className="max-w-[40%] truncate rounded-lg px-2 py-1 text-sm text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800">
              {a.taskTitle}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}


/** ADR 0232: Bereich einer Datei bzw. eines Ordners – der des obersten Ordners darüber */
function folderArea(byId: Map<string, FolderDto>, folderId: string | null): string | null {
  let f = folderId ? byId.get(folderId) : undefined;
  for (let n = 0; f?.parentId && n < 50; n++) f = byId.get(f.parentId);
  return f?.areaId ?? null;
}

/** ADR 0306: host of a link entry for the row (no request to the address) */
function hostOf(url: string) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}
