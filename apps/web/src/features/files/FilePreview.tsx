import { useLocation } from '@tanstack/react-router';
import { documentTarget, uniquePage } from '../search/documentTarget.js';
import { imagePreviewUrl } from '../../platform/imagePreview.js';
import { JournalCapture } from '../journal/JournalCapture.js';
import '../../i18n/deLazy.js';
import { touchRecent } from '../../platform/recent.js';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { lazy, Suspense } from 'react';
import { textFileFormat, TEXT_FILE_MAX_BYTES } from '@werft/domain';
const TextFileEditor = lazy(() => import('./TextFileEditor.js'));
const WebLinkSheet = lazy(() => import('./WebLinkSheet.js'));
const RemotePanel = lazy(() => import('./RemoteFile.js'));
const MarkdownPreview = lazy(() => import('./MarkdownPreview.js'));
const AiFilePanel = lazy(() => import('../ai/AiFile.js').then((m) => ({ default: m.AiFilePanel })));
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { preview } from '../../platform/preview.js';
import { useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Download, FileText, History, Link2, Trash2, Upload } from 'lucide-react';
import { formatBytes, INLINE_IMAGE_TYPES } from '@werft/domain';
import type { FileDto, FilePreviewDto, FileVersionDto, LinkCheckDto, ProjectMemberDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { useFileTags, useFileVersions, useMe } from '../../platform/queries.js';
import { Sheet, useSheetDocked } from '../../ui/Sheet.js';
import { DetailModeToggle, useDetailFull } from '../../ui/detailMode.js';
import { useMedia } from '../../ui/useMedia.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaPath } from '../areas/areaOrigin.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button, Notice } from '../../ui/ui.js';
import { useRights } from '../../platform/rights.js';
import { markFileSeen, restoreVersion, trashFile, uploadFiles } from './fileActions.js';
import { FileComments, useFileCommentList } from './FileComments.js';
import { ApprovalPanel } from '../approvals/ApprovalPanel.js';
import { LinkedHere } from '../project/Linked.js';
import { MarkLayer, marks, useMarks } from './markers.js';
import { MediaPreview } from './MediaMarks.js';
import { MediaViewer, mediaKind, OpenLargeButton } from './MediaViewer.js';
import { TagChips, TagSheet } from './FileTags.js';
import { Tag as TagIcon } from 'lucide-react';
import { isSvg } from './svg.js';
import { SvgPreview } from './SvgPreview.js';

const TEXT = /^(text\/|application\/(json|xml|csv))/;

/** ADR 0130: Office files get a PDF preview per version (server, limited run) */
const OFFICE = /\.(docx|xlsx|pptx|odt|ods|odp)$/i;
export const isOffice = (f: FileDto) => OFFICE.test(f.name);
export function useOfficePreview(file: FileDto, version: FileVersionDto | null | undefined, enabled = true) {
  const vid = version && !version.current ? version.id : undefined;
  return useQuery({
    queryKey: ['p', file.projectId, 'file-preview', file.id, vid ?? file.versionNumber, preview()?.userId ?? null],
    queryFn: ({ signal }) => api.get<FilePreviewDto>(`/api/files/${file.id}/preview${vid ? `?version=${vid}` : ''}`, { signal }),
    enabled: enabled && isOffice(file),
    refetchInterval: (q) => (q.state.data?.state === 'pending' ? 2000 : false),
  });
}
const TEXT_MAX = 512 * 1024;

/**
 * Download/Preview URL. Without `versionId` The current version is loaded – then hangs `v` the record status so
 * that the browser never shows the old content after a new or restored version (Audit F01).
 */
export const downloadUrl = (f: FileDto, versionId?: string, inline = false) => {
  const q = new URLSearchParams();
  if (versionId) q.set('version', versionId);
  else q.set('v', String(f.version));
  if (inline) q.set('inline', '1');
  return `/api/files/${f.id}/download?${q.toString()}`;
};

/**
 * Preview and versions of a file (package P11): images directly, PDFs via pdf.js, text as text; everything else
 * to download. Among them the versions – to make each one accessible, each one back to the current.
 */
export function FilePreview({
  file,
  members,
  onClose,
  siblings = [],
  onNavigate,
  onOpenTask,
  actions,
  float,
  areaId = null,
}: {
  file: FileDto | null;
  /** ADR 0232: File area (via its top folder) – full path in the head */
  areaId?: string | null;
  members: ProjectMemberDto[];
  onClose: () => void;
  /** ADR 0226: additional actions in the head (e.g. “Open in tray” next to a note) */
  actions?: ReactNode;
  /** ADR 0226: lying next to a note above the contents (ADR 0223) instead of pushing the note together */
  float?: boolean;
  /** AF21: the displayed collection (same order) for On/Back */
  siblings?: FileDto[];
  onNavigate?: (f: FileDto) => void;
  onOpenTask?: (id: string) => void;
}) {
  // F01: a task open above is at the top – the file workstation remains open below
  const taskOpen = !!(useSearch({ strict: false }) as { aufgabe?: string }).aufgabe;
  const index = file ? siblings.findIndex((x) => x.id === file.id) : -1;
  const prev = index > 0 ? siblings[index - 1] : undefined;
  const next = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : undefined;
  // Scroll left/right arrow keys (not when typing)
  useEffect(() => {
    if (!file || !onNavigate || taskOpen) return;
    const on = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowLeft' && prev) (e.preventDefault(), onNavigate(prev));
      if (e.key === 'ArrowRight' && next) (e.preventDefault(), onNavigate(next));
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [file, prev, next, onNavigate, taskOpen]);
  const navigation =
    file && onNavigate && siblings.length > 1 && index >= 0 ? (
      <div className="-mt-2 mb-3 flex items-center justify-end gap-1" role="group" aria-label={t('files.content')}>
        <button
          type="button"
          disabled={!prev}
          onClick={() => prev && onNavigate(prev)}
          aria-label={t('files.prev')}
          title={prev?.name ?? t('files.prev')}
          className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
        >
          <ChevronLeft className="size-5" aria-hidden />
        </button>
        <span className="min-w-14 text-center text-xs text-zinc-500" aria-live="polite">
          {t('files.position', { n: index + 1, total: siblings.length })}
        </span>
        <button
          type="button"
          disabled={!next}
          onClick={() => next && onNavigate(next)}
          aria-label={t('files.next')}
          title={next?.name ?? t('files.next')}
          className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
        >
          <ChevronRight className="size-5" aria-hidden />
        </button>
      </div>
    ) : undefined;
  const full = useDetailFull('file');
  return (
    <Sheet open={!!file} dock={float ? 'float' : true} full={full} modeToggle={<DetailModeToggle kind="file" />} onClose={onClose} title={file?.name ?? ''} wide="workspace" under={taskOpen} header={file && <DetailHead title={file.name} meta={<AreaPath areaId={areaId} />} contentKey={`file:${file.id}`} actions={actions} />}>
      {!full && navigation}
      {file && <PreviewBody key={`${file.id}:${full ? 'full' : 'sheet'}`} file={file} members={members} onClose={onClose} nav={full ? navigation : undefined} {...(onOpenTask ? { onOpenTask } : {})} />}
    </Sheet>
  );
}

type Tab = 'preview' | 'comments' | 'versions' | 'context';
const wideScreen = () => typeof window !== 'undefined' && window.matchMedia?.('(min-width: 1024px)').matches;

/**
 * Project Island W08: File as workstation. Up the work status (version, from whom, when, open feedback,
 * approval), on the desktop next to feedback / versions / context, on the mobile phone everything as a tab.
 * Older versions can be viewed; a feedback binds to the viewed version.
 */
function PreviewBody({ file, members, onClose, onOpenTask, nav }: { file: FileDto; members: ProjectMemberDto[]; onClose: () => void; onOpenTask?: (id: string) => void; nav?: ReactNode }) {
  // 0.206.2 (ADR 0213): docked and narrow (e.g. iPad transverse, 1280–1620 px) – feedback remains next to the
  // Preview, in a narrower column (18rem) that stops when scrolling multipage PDFs
  const sheetMode = useSheetDocked();
  const docked = sheetMode.narrow;
  const full = sheetMode.full;
  const isWide = () => wideScreen();
  // AF14: Remember open file for “Continue”
  useEffect(() => touchRecent('file', file.id), [file.id]);
  // W08: open = read (even if new comes during viewing)
  useEffect(() => markFileSeen(file), [file.id, file.unread]); // eslint-disable-line react-hooks/exhaustive-deps
  const input = useRef<HTMLInputElement>(null);
  const [editingText, setEditingText] = useState(false);
  const [editingLink, setEditingLink] = useState(false);
  const rights = useRights();
  const versions = useFileVersions(file.projectId, file.id);
  // F02: from a task immediately show the relevant feedback
  const focusComment = (useSearch({ strict: false }) as { rueckmeldung?: string }).rueckmeldung;
  const [tab, setTab] = useState<Tab>(() => (focusComment || isWide() ? 'comments' : 'preview'));
  const [viewing, setViewing] = useState<FileVersionDto | null>(null);
  const office = useOfficePreview(file, viewing);
  // 0.146: Open additional media large (zoom, playback) – Office via the finished PDF preview
  const [large, setLarge] = useState(false);
  const vid = viewing && !viewing.current ? viewing.id : undefined;
  const big = (() => {
    const k = mediaKind(vid ? viewing!.mime : file.mime, file.name);
    if (k) return { kind: k, src: downloadUrl(file, vid, k !== 'pdf' && k !== 'svg') };
    if (isOffice(file) && office.data?.state === 'ready') return { kind: 'pdf' as const, src: `/api/files/${file.id}/preview.pdf${vid ? `?version=${vid}` : ''}` };
    return null;
  })();
  // ADR 0094: Markings – fresh for each open file; on the mobile phone, the tab changes to the location or to the feedback
  useEffect(() => {
    marks.reset(file.id);
    return () => marks.reset(null);
  }, [file.id]);
  const m = useMarks();
  useEffect(() => {
    if (isWide()) return;
    if (m.picking) setTab('preview');
    else if (m.draft) setTab('comments');
  }, [m.picking, !!m.draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (isWide() || !m.active) return;
    setTab(m.from === 'pin' ? 'comments' : 'preview');
  }, [m.active, m.from]);
  // new or restored version: again show the current version
  useEffect(() => setViewing(null), [file.versionNumber]);
  const name = (id: string | null) => members.find((m) => m.userId === id)?.name ?? '?';
  // open feedback from the list itself (including own, not yet confirmed) – not from the storage status
  const comments = useFileCommentList(file.projectId, file.id);
  const openCount = comments.loading ? file.openComments : comments.items.filter((c) => !c.parentId && !c.deleted && c.state === 'open').length;
  const panel: Exclude<Tab, 'preview'> = tab === 'preview' ? 'comments' : tab;
  const current = (versions.data?.items ?? []).find((v) => v.current);
  const tabs: { id: Tab; label: string }[] = [
    { id: 'preview', label: t('fileWork.preview') },
    { id: 'comments', label: openCount ? t('fileWork.commentsN', { n: openCount }) : t('fileWork.comments') },
    {
      id: 'versions',
      label: file.versionCount > 1 ? t('fileWork.versionsN', { n: file.versionCount }) : t('files.versions'),
    },
    { id: 'context', label: t('fileWork.context') },
  ];
  const versionsSection = (
    <DetailSection id={`file-${file.id}-versions`} title={t('files.versions')} icon={History} count={file.versionCount} data-detail-section="fassungen">
      {!file.link && !file.remote && /[.](pdf|docx|xlsx|pptx)$/i.test(file.name) &&
        <SearchStatus id={file.id} version={file.versionNumber} />}
                    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {(versions.data?.items ?? []).map((v) => (
                        <li key={v.id} data-version={v.number} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                          <span className="font-medium">{t('files.versionOf', { n: v.number })}</span>
                          {v.current && <span className="rounded-full bg-zinc-100 px-2 text-xs dark:bg-zinc-800">{t('files.current')}</span>}
                          <span className="min-w-0 flex-1 truncate text-zinc-500">
                            {name(v.uploaderId)} · {formatWhen(v.createdAt)} · {formatBytes(v.size)}
                          </span>
                          {!v.current && (
                            <Button
                              variant="ghost"
                              aria-pressed={viewing?.id === v.id}
                              onClick={() => {
                                setViewing(v);
                                if (!isWide()) setTab('preview');
                              }}
                            >
                              {t('fileWork.view', { n: v.number })}
                            </Button>
                          )}
                          <a
                            href={downloadUrl(file, v.id)}
                            className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
                            aria-label={t('files.downloadVersion', { n: v.number })}
                          >
                            <Download className="size-4" aria-hidden />
                          </a>
                          {!v.current && !file.deletedAt && rights.edit && (
                            <Button variant="ghost" onClick={() => restoreVersion(file, v.id, v.number)}>
                              {t('files.makeCurrent')}
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </DetailSection>
  );
  const contextSection = (
    <DetailSection id={`file-${file.id}-context`} title={t('fileWork.context')} icon={Link2} data-detail-section="verwendung">
                    {/* Audit F10: File shortcuts (also tasks from the storage) */}
                    <LinkedHere projectId={file.projectId} self={{ kind: 'file', id: file.id }} />
                  </DetailSection>
  );
  const commentsEl = (
    <FileComments file={file} members={members} markable={markable(file, viewing) || office.data?.state === 'ready'} timeable={timeable(file, viewing)} {...(focusComment ? { focusId: focusComment } : {})} viewing={viewing && !viewing.current ? { id: viewing.id, number: viewing.number } : null} {...(onOpenTask ? { onOpenTask } : {})} />
  );
  const stateLine = (
    <p data-file-state="" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-600 dark:text-zinc-300">
        <span className="font-medium">
          {t('files.versionOf', { n: file.versionNumber })}
          {file.versionCount > 1 ? ` / ${file.versionCount}` : ''}
        </span>
        <span>
          ·{' '}
          {t('fileWork.updatedBy', {
            name: name(current?.uploaderId ?? file.uploaderId),
            when: formatWhen(file.updatedAt),
          })}
        </span>
        <span>
          · {t('files.typeOf', { type: typeName(file) })}, {formatBytes(file.size)}
        </span>
        <span className={openCount ? 'font-medium text-amber-800 dark:text-amber-200' : ''}>· {openCount ? t('fileWork.open', { n: openCount }) : t('fileWork.noneOpen')}</span>
        {file.approval && <ApprovalBadge approval={file.approval} current={file.versionNumber} />}
      </p>
  );
  const actionsBar = (
    <div className="flex flex-wrap gap-2">
        <a
          href={downloadUrl(file)}
          download={file.name}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 px-4 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          <Download className="size-4" aria-hidden /> {t('files.download')}
        </a>
        {!file.deletedAt && <JournalCapture source={{ projectId: file.projectId, kind: 'file', id: file.id, title: file.name, areaId: null }} />}
        {!file.deletedAt && rights.edit && (
          <>
            {!viewing && textFileFormat(file.name, file.mime) && file.size <= TEXT_FILE_MAX_BYTES && <Button onClick={() => setEditingText(true)}><FileText className="size-4" aria-hidden />{t('textFile.edit')}</Button>}
            {!viewing && file.link && !file.remote && (
              <Button onClick={() => setEditingLink(true)} data-file-link-edit="">
                <Link2 className="size-4" aria-hidden />
                {t('fileLink.edit')}
              </Button>
            )}
            {editingLink && <Suspense fallback={null}><WebLinkSheet projectId={file.projectId} folderId={file.folderId} file={file} onClose={() => setEditingLink(false)} /></Suspense>}
            {editingText && <Suspense fallback={null}><TextFileEditor file={file} projectId={file.projectId} folderId={file.folderId} format={textFileFormat(file.name, file.mime)!} onClose={() => setEditingText(false)} /></Suspense>}
            {!file.link && (
              <Button onClick={() => input.current?.click()}>
                <Upload className="size-4" aria-hidden /> {t('files.uploadVersion')}
              </Button>
            )}
            {rights.remove && (
              <Button
                variant="danger"
                onClick={() => {
                  onClose();
                  trashFile(file);
                }}
              >
                <Trash2 className="size-4" aria-hidden /> {t('files.delete')}
              </Button>
            )}
          </>
        )}
        <input
          ref={input}
          type="file"
          hidden
          aria-label={t('files.uploadVersion')}
          onChange={(e) => {
            if (e.target.files?.[0]) uploadFiles(file.projectId, file.folderId, [e.target.files[0]], file.id);
            e.target.value = '';
          }}
        />
      </div>
  );
  const previewEl = <Preview key={viewing?.id ?? file.versionNumber} file={file} version={viewing} />;
  const banners = (
    <>
      {viewing && (
        <div data-viewing-version="" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-1 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <span className="flex-1">{t('fileWork.viewing', { n: viewing.number, who: name(viewing.uploaderId), when: formatWhen(viewing.createdAt) })}</span>
          <Button variant="ghost" onClick={() => setViewing(null)}>
            {t('fileWork.toCurrent')}
          </Button>
        </div>
      )}
      {m.picking && m.fileId === file.id && (
        <div data-marking="" className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--color-accent)]/10 px-3 py-1 text-sm">
          <span className="flex-1">{t('marks.picking')}</span>
          <Button variant="ghost" onClick={() => marks.set({ picking: false })}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </>
  );
  if (full)
    return (
      <FileFull
        info={
          <>
            {stateLine}
            {actionsBar}
            <div className="flex flex-wrap items-center gap-2" data-preview-tags="">
              <PreviewTags file={file} />
            </div>
            <ApprovalPanel projectId={file.projectId} kind="file" targetId={file.id} title={file.name} currentVersion={file.versionNumber} />
            {versionsSection}
            {contextSection}
            {!file.deletedAt && !viewing && <Suspense fallback={null}><AiFilePanel file={file} /></Suspense>}
          </>
        }
        stage={
          <>
            {banners}
            {previewEl}
            {large && big && <MediaViewer file={file} kind={big.kind} src={big.src} downloadHref={downloadUrl(file, vid)} onClose={() => setLarge(false)} />}
          </>
        }
        tools={
          <>
            {nav}
            {big && <OpenLargeButton onOpen={() => setLarge(true)} />}
          </>
        }
        comments={commentsEl}
        openCount={openCount}
      />
    );
  return (
    <div className="space-y-4">
      {/* Work status: what is it, how far, what is open */}
      {stateLine}
      {actionsBar}
      <div className={docked ? 'grid grid-cols-[minmax(0,1fr)_18rem] items-start gap-4' : 'lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-6'}>
        <div className={`${tab === 'preview' ? '' : 'hidden'} min-w-0 space-y-2 lg:block`}>
          {viewing && (
            <div data-viewing-version="" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-1 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
              <span className="flex-1">
                {t('fileWork.viewing', {
                  n: viewing.number,
                  who: name(viewing.uploaderId),
                  when: formatWhen(viewing.createdAt),
                })}
              </span>
              <Button variant="ghost" onClick={() => setViewing(null)}>
                {t('fileWork.toCurrent')}
              </Button>
            </div>
          )}
          {m.picking && m.fileId === file.id && (
            <div data-marking="" className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--color-accent)]/10 px-3 py-1 text-sm">
              <span className="flex-1">{t('marks.picking')}</span>
              <Button variant="ghost" onClick={() => marks.set({ picking: false })}>
                {t('common.cancel')}
              </Button>
            </div>
          )}
          {/* 0.152 (ADR 0154): See and edit tags in preview; next to it “Open big” */}
          <div className="flex flex-wrap items-center gap-2" data-preview-tags="">
            <PreviewTags file={file} />
            {big && (
              <span className="ml-auto">
                <OpenLargeButton onOpen={() => setLarge(true)} />
              </span>
            )}
          </div>
          <Preview key={viewing?.id ?? file.versionNumber} file={file} version={viewing} />
          {large && big && <MediaViewer file={file} kind={big.kind} src={big.src} downloadHref={downloadUrl(file, vid)} onClose={() => setLarge(false)} />}
          {/* Stage C: approval of a version – part of the work status, therefore directly under the preview */}
          <div className="pt-3">
            <ApprovalPanel projectId={file.projectId} kind="file" targetId={file.id} title={file.name} currentVersion={file.versionNumber} />
          </div>
          {/* ADR 0329: Understanding files */}
          {!file.deletedAt && !viewing && <Suspense fallback={null}><AiFilePanel file={file} /></Suspense>}
        </div>
        <div className={docked ? 'sticky top-0 min-w-0' : 'mt-4 lg:sticky lg:top-0 lg:mt-0'}>
          <div role="tablist" aria-label={t('fileWork.tabs')} className="-mx-1 mb-3 flex gap-1 overflow-x-auto px-1 relative">
            {tabs.map((x) => {
              const selected = x.id === tab || (x.id === 'comments' && tab === 'preview' && isWide());
              return (
                <button
                  key={x.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setTab(x.id)}
                  className={`min-h-11 shrink-0 rounded-lg px-3 text-sm ${x.id === 'preview' ? 'lg:hidden' : ''} ${selected ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}
                >
                  {x.label}
                </button>
              );
            })}
          </div>
          <div role="tabpanel" className={tab === 'preview' ? 'hidden lg:block' : ''}>
            {/* Build on the mobile phone only when the rider is selected – the opening remains fast */}
            {(tab !== 'preview' || isWide()) && (
              <>
                {panel === 'comments' && commentsEl}
                {panel === 'versions' && versionsSection}
                {panel === 'context' && contextSection}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * ADR 0359: File in full screen - the preview gets the whole height and center (on a darker background), on the
 * left is the file itself (status, actions, tags, approval, frames, context), on the right is the feedback with
 * own scrolling.
 */
function FileFull({ info, stage, tools, comments, openCount }: { info: ReactNode; stage: ReactNode; tools: ReactNode; comments: ReactNode; openCount: number }) {
  const three = useMedia('(min-width: 1440px)');
  const [pane, setPane] = useState<'comments' | 'file'>('comments');
  const infoCol = <div className="space-y-4" data-file-full-info="">{info}</div>;
  const commentsCol = <div data-file-full-comments="">{comments}</div>;
  return (
    <div className={`grid h-full min-h-0 ${three ? 'grid-cols-[19rem_minmax(0,1fr)_27rem]' : 'grid-cols-[minmax(0,1fr)_26rem]'}`} data-file-full="">
      {three && (
        <aside className="min-h-0 overflow-y-auto border-r border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950" aria-label={t('fileWork.fullInfo')}>
          {infoCol}
        </aside>
      )}
      <section className="flex min-h-0 flex-col bg-zinc-200/60 dark:bg-black/40" aria-label={t('fileWork.preview')} data-file-full-stage="">
        <div className="flex min-h-12 shrink-0 items-center justify-end gap-2 px-4 pt-2 [&>div]:m-0">{tools}</div>
        <div className="file-full-stage min-h-0 flex-1 space-y-3 overflow-auto px-6 pb-6">{stage}</div>
      </section>
      <aside className="flex min-h-0 flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950" aria-label={t('fileWork.comments')}>
        {!three && (
          <div role="tablist" className="flex shrink-0 gap-1 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
            {(['comments', 'file'] as const).map((id) => (
              <button key={id} type="button" role="tab" aria-selected={pane === id} onClick={() => setPane(id)} className="min-h-10 rounded-lg px-3 text-sm aria-selected:bg-zinc-900 aria-selected:font-medium aria-selected:text-white hover:bg-zinc-100 aria-selected:hover:bg-zinc-900 dark:aria-selected:bg-zinc-100 dark:aria-selected:text-zinc-900 dark:hover:bg-zinc-800" data-file-full-tab={id}>
                {id === 'comments' ? (openCount ? t('fileWork.commentsN', { n: openCount }) : t('fileWork.comments')) : t('fileWork.fullInfo')}
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {three ? commentsCol : pane === 'comments' ? commentsCol : infoCol}
        </div>
      </aside>
    </div>
  );
}

/** Scarcely accepted, with version reference (“for version 2”, if there is now a newer one) */
export function ApprovalBadge({ approval, current }: { approval: NonNullable<FileDto['approval']>; current: number }) {
  const tone =
    approval.state === 'approved'
      ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100'
      : approval.state === 'changes'
        ? 'bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-100'
        : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100';
  const older = approval.versionNumber !== null && approval.versionNumber < current;
  return (
    <span data-file-approval={approval.state} className={`inline-flex items-center rounded-full px-2 text-xs ${tone}`}>
      {t(`fileWork.approval.${approval.state}`)}
      {older ? ` · ${t('fileWork.forVersion', { n: approval.versionNumber! })}` : ''}
    </span>
  );
}

/** ADR 0094: Marks in images and PDFs – ADR 0341: and on a video image */
function markable(f: FileDto, v: FileVersionDto | null) {
  const mime = v && !v.current ? v.mime : f.mime;
  if ((v && !v.current ? v.link : f.link)) return false;
  return (INLINE_IMAGE_TYPES as readonly string[]).includes(mime) || mime === 'application/pdf' || mime.startsWith('video/') || (!v && f.name.toLowerCase().endsWith('.pdf'));
}

/** ADR 0341: Feedback at time points in video and audio */
function timeable(f: FileDto, v: FileVersionDto | null) {
  const mime = v && !v.current ? v.mime : f.mime;
  if ((v && !v.current ? v.link : f.link)) return false;
  return mime.startsWith('video/') || mime.startsWith('audio/');
}

/** Readable file type: extension, otherwise media type */
function typeName(f: FileDto): string {
  const dot = f.name.lastIndexOf('.');
  return dot > 0 && dot < f.name.length - 1 ? f.name.slice(dot + 1).toUpperCase() : f.mime || '?';
}

/** Stage E: own changes (send feedback) do not redraw the preview – it only attaches to the file and version */
export const Preview = memo(function Preview({ file, version }: { file: FileDto; version?: FileVersionDto | null }) {
  // ADR 0359: in full screen, the preview fills the height of the stage
  const full = useSheetDocked().full;
  const maxH = full ? 'max-h-[calc(100vh-8.5rem)]' : 'max-h-[70vh]';
  const vid = version && !version.current ? version.id : undefined;
  const mime = vid ? version!.mime : file.mime;
  const src = downloadUrl(file, vid, true);
  const versionNumber = vid ? version!.number : file.versionNumber;
  // ADR 0306: a link opens in a new tab – Werft itself never requests the address
  const link = vid ? version!.link : file.link;
  // ADR 0363: a linked external file shows the current file of its service (opened with the viewer's account)
  if (file.remote && !vid) {
    const inner = (m: string, name: string) => m.startsWith('video/') ? (
      <video controls preload="metadata" src={src} className={`mx-auto block ${maxH} max-w-full rounded-lg bg-black`} data-remote-video="" />
    ) : m.startsWith('audio/') ? (
      <audio controls preload="metadata" src={src} className="w-full" data-remote-audio="" />
    ) : (INLINE_IMAGE_TYPES as readonly string[]).includes(m) ? (
      <img src={src} alt={name} decoding="async" className={`mx-auto block ${maxH} max-w-full rounded-lg bg-zinc-100 shadow-sm dark:bg-zinc-900`} data-remote-image="" />
    ) : m === 'application/pdf' ? (
      <PdfPreview url={downloadUrl(file)} mark={{ projectId: file.projectId, fileId: file.id, versionNumber }} />
    ) : undefined;
    return <Suspense fallback={null}><RemotePanel file={file}>{inner}</RemotePanel></Suspense>;
  }
  if (link) return <LinkPanel url={link} file={vid ? undefined : file} />;
  if (isSvg(mime, file.name)) return <SvgPreview url={downloadUrl(file, vid)}>{(image, onError) => <img src={image} alt={file.name} onError={onError} className={`mx-auto block ${maxH} max-w-full rounded-lg bg-white p-2`} data-svg-preview="" />}</SvgPreview>;
  // AF21: Audio and video with controls – nothing starts by itself, loading only when required
  // ADR 0341: feedback at points in time (and spots on a video frame)
  if (mime.startsWith('video/')) return <MediaPreview file={file} src={src} kind="video" versionNumber={versionNumber} />;
  if (mime.startsWith('audio/')) return <MediaPreview file={file} src={src} kind="audio" versionNumber={versionNumber} />;
  if ((INLINE_IMAGE_TYPES as readonly string[]).includes(mime)) {
    // ADR 0094: Frame = image area so that markings are located exactly on the image
    return (
      <div className="relative mx-auto w-fit max-w-full" data-markable="">
        <img src={full ? src : imagePreviewUrl(src, 1280)} alt={file.name} decoding="async" className={`block ${maxH} max-w-full rounded-lg bg-zinc-100 shadow-sm dark:bg-zinc-900`} />
        <MarkLayer projectId={file.projectId} fileId={file.id} versionNumber={versionNumber} />
      </div>
    );
  }
  if (mime === 'application/pdf' || (!vid && file.name.toLowerCase().endsWith('.pdf'))) return <PdfPreview url={downloadUrl(file, vid)} mark={{ projectId: file.projectId, fileId: file.id, versionNumber }} />;
  if (isOffice(file)) return <OfficePreview file={file} version={version} />;
  if ((TEXT.test(mime) || textFileFormat(file.name, mime) === 'md') && (vid ? version!.size : file.size) <= TEXT_MAX) return <TextPreview key={downloadUrl(file, vid)} url={downloadUrl(file, vid)} markdown={/\.md$/i.test(file.name)} />;
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl bg-zinc-50 p-8 text-center text-sm text-zinc-500 dark:bg-zinc-900">
      <FileText className="size-10" aria-hidden />
      <span>{t('files.noPreview')}</span>
      <a
        href={downloadUrl(file, vid)}
        download={file.name}
        data-no-preview-download=""
        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 font-medium text-[var(--color-accent-text)] hover:underline"
      >
        <Download className="size-4" aria-hidden /> {t('files.noPreviewDownload')}
      </a>
    </div>
  );
});

/** ADR 0130: Office preview – pages/slides as PDF, spreadsheets with sheet list; error clearly named, download remains */
function OfficePreview({ file, version }: { file: FileDto; version?: FileVersionDto | null }) {
  const vid = version && !version.current ? version.id : undefined;
  const q = useOfficePreview(file, version);
  const [busy, setBusy] = useState(false);
  const p = q.data;
  const download = (
    <a href={downloadUrl(file, vid)} download={file.name} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 font-medium text-[var(--color-accent-text)] hover:underline">
      <Download className="size-4" aria-hidden /> {t('files.noPreviewDownload')}
    </a>
  );
  if (!p || p.state === 'pending')
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl bg-zinc-50 p-8 text-center text-sm text-zinc-500 dark:bg-zinc-900" data-office-preview="pending">
        <FileText className="size-10 animate-pulse" aria-hidden />
        <span>{t('office.pending')}</span>
      </div>
    );
  if (p.state === 'failed' || p.state === 'none')
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl bg-zinc-50 p-8 text-center text-sm text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300" data-office-preview="failed" data-reason={p.reason ?? ''}>
        <FileText className="size-10" aria-hidden />
        <span>{t(`office.reason.${p.reason ?? 'damaged'}`)}</span>
        {download}
        {(p.reason === 'timeout' || p.reason === 'damaged') && (
          <Button
            variant="ghost"
            busy={busy}
            onClick={async () => {
              setBusy(true);
              await api.post(`/api/files/${file.id}/preview/retry${vid ? `?version=${vid}` : ''}`, {}).catch(() => {});
              await q.refetch();
              setBusy(false);
            }}
          >
            {t('office.retry')}
          </Button>
        )}
      </div>
    );
  return (
    <div className="space-y-2" data-office-preview="ready">
      <p className="text-xs text-zinc-500">
        {t('office.note', { n: p.pages ?? 0 })}
        {p.sheets?.length ? ` ${t('office.sheets', { list: p.sheets.join(' · ') })}` : ''}
      </p>
      <PdfPreview url={`/api/files/${file.id}/preview.pdf${vid ? `?version=${vid}` : ''}`} mark={{ projectId: file.projectId, fileId: file.id, versionNumber: vid ? version!.number : file.versionNumber }} />
    </div>
  );
}

function TextPreview({ url, markdown = false }: { url: string; markdown?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((x) => alive && setText(x))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [url]);
  if (failed) return <p className="rounded-xl bg-zinc-50 p-4 text-sm text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300">{t('files.previewError')}</p>;
  if (markdown && text !== null) return <Suspense fallback={<p className="p-4 text-sm text-zinc-500">{t('common.loading')}</p>}><MarkdownPreview content={text} /></Suspense>;
  return <pre className="max-h-[60vh] overflow-auto rounded-xl bg-zinc-50 p-4 text-xs whitespace-pre-wrap dark:bg-zinc-900">{text ?? t('common.loading')}</pre>;
}

const PDF_PAGES = 10;

function PdfPreview({ url, mark }: { url: string; mark: { projectId: string; fileId: string; versionNumber: number } }) {
  const full = useSheetDocked().full;
  const box = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState(0);
  const [shown, setShown] = useState(PDF_PAGES);
  const hash = useLocation({ select: l => l.hash });
  const [target] = useState(() => documentTarget(hash, mark.fileId, mark.versionNumber));
  const [first, setFirst] = useState(1);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const doc = useRef<Awaited<ReturnType<typeof import('./pdf.js').openPdf>> | null>(null);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const [{ openPdf }, bytes] = await Promise.all([import('./pdf.js'), fetch(url, { signal: controller.signal }).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))]);
        const d = await openPdf(bytes, controller.signal);
        if (!alive) return d.destroy();
        doc.current = d;
        let position = 0;
        if (typeof target === 'number' && target <= d.pages) position = target;
        if (typeof target === 'string') {
          const scan = new AbortController();
          controller.signal.addEventListener('abort', () => scan.abort(), { once: true });
          const timeout = setTimeout(() => scan.abort(), 3000);
          position = await Promise.race([
            uniquePage(d.pages, target, n => d.text(n), scan.signal),
            new Promise<number>(resolve => scan.signal.addEventListener('abort', () => resolve(0), { once: true })),
          ]).catch(() => 0);
          clearTimeout(timeout);
        }
        if (!alive) return;
        setMissing(!!target && !position);
        setFirst(position || 1);
        setShown(position ? 1 : PDF_PAGES);
        setPages(d.pages);
      } catch {
        if (alive) setError(t('files.pdfError'));
      }
    })();
    return () => {
      alive = false;
      controller.abort();
      doc.current = null;
    };
  }, [url, target]);

  useEffect(() => {
    const d = doc.current;
    if (!d || !box.current) return;
    const width = Math.min(box.current.clientWidth, full ? 1400 : 900);
    const canvases = [...box.current.querySelectorAll('canvas')];
    void (async () => {
      for (const [i, c] of canvases.entries())
        if (!c.dataset.done)
          await d
            .render(first + i, c, width)
            .then(() => (c.dataset.done = '1'))
            .catch(() => {});
    })();
  }, [pages, shown, full, first]);

  useEffect(() => {
    if (pages && target && !missing) box.current?.querySelector('canvas')?.focus();
  }, [pages, target, missing]);

  if (error) return <Notice kind="error">{error}</Notice>;
  return (
    <div ref={box} className="space-y-3" aria-label={t('files.pdfPages', { n: pages })}>
      {!pages && <p className="text-sm text-zinc-500">{t('common.loading')}</p>}
      {missing && <p role="status" className="text-sm">{t('files.matchMissing')}</p>}
      {first > 1 && <Button variant="ghost" onClick={() => {
        const previous = Math.min(first - 1, PDF_PAGES);
        setFirst(first - previous);
        setShown(shown + previous);
      }}>{t('files.previousPages')}</Button>}
      {Array.from({ length: Math.min(pages - first + 1, shown) }, (_, i) => (
        <div key={first + i} className="relative mx-auto w-fit max-w-full" data-markable="">
          <canvas tabIndex={-1} className="block rounded-lg shadow" aria-label={t('files.pdfPage', { n: first + i })} />
          <MarkLayer {...mark} page={first + i} />
        </div>
      ))}
      {pages >= first + shown && (
        <Button variant="ghost" onClick={() => setShown((s) => s + PDF_PAGES)}>
          {t('files.pdfMore', { n: pages - first - shown + 1 })}
        </Button>
      )}
    </div>
  );
}

function PreviewTags({ file }: { file: FileDto }) {
  const rights = useRights();
  const tags = useFileTags(file.projectId).data;
  const [open, setOpen] = useState(false);
  return (
    <>
      <TagChips ids={file.tagIds} tags={tags} max={6} />
      {rights.edit && (
        <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm text-[var(--color-accent-text)] hover:bg-zinc-100 dark:hover:bg-zinc-800" data-preview-tags-edit="">
          <TagIcon className="size-4" aria-hidden /> {file.tagIds?.length ? t('tags.menu') : t('tags.add')}
        </button>
      )}
      {open && <TagSheet projectId={file.projectId} files={[file]} onClose={() => setOpen(false)} />}
    </>
  );
}

function LinkPanel({ url, file }: { url: string; file?: FileDto }) {
  const lookup = !!useMe().data?.linkLookup;
  const rights = useRights();
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<LinkCheckDto | null>(file?.linkCheck ?? null);
  useEffect(() => setCheck(file?.linkCheck ?? null), [file?.linkCheck]);
  async function checkNow() {
    if (!file) return;
    setBusy(true);
    try {
      setCheck(await api.post<LinkCheckDto>(`/api/files/${file.id}/link-check`, {}));
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  let host = url;
  try {
    host = new URL(url).host.replace(/^www\./, '');
  } catch {
    /* stored addresses are checked on saving; show them as they are */
  }
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl bg-zinc-50 p-8 text-center dark:bg-zinc-900" data-file-link-panel="">
      <Link2 className="size-10 text-zinc-400" aria-hidden />
      <span className="text-lg font-semibold">{host}</span>
      <span className="max-w-full text-xs break-all text-zinc-500">{url}</span>
      <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-on-accent hover:bg-accent-hover" data-file-link-open="">
        {t('fileLink.open')}
      </a>
      <span className="text-xs text-zinc-500">{t('fileLink.external')}</span>
      {/* ADR 0318: only when the instance allows fetching links */}
      {lookup && file && (
        <div className="flex flex-col items-center gap-1 text-xs" data-link-check={check ? (check.ok ? 'ok' : 'broken') : 'none'}>
          {check && (
            <span className={check.ok ? 'text-zinc-500' : 'font-medium text-red-700 dark:text-red-400'}>
              {check.ok ? t('linkCheck.ok', { when: formatWhen(check.checkedAt) }) : t('linkCheck.broken', { reason: t(`linkCheck.reason.${check.reason ?? 'error'}`), since: formatWhen(check.brokenSince ?? check.checkedAt) })}
            </span>
          )}
          {!rights.guest && (
            <Button variant="secondary" busy={busy} onClick={() => void checkNow()} data-link-check-now="">
              {t('linkCheck.now')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const searchStatus = {
  ocr: 'fileIndex.ocr', ocr_pending: 'fileIndex.ocrPending', ocr_empty: 'fileIndex.ocrEmpty',
  ocr_limit: 'fileIndex.limit', ocr_unavailable: 'fileIndex.unavailable', ocr_failed: 'fileIndex.failed',
  pending: 'fileIndex.pending', ready: 'fileIndex.ready', limit: 'fileIndex.limit',
  encrypted: 'fileIndex.encrypted', failed: 'fileIndex.failed', empty: 'fileIndex.empty', unavailable: 'fileIndex.unavailable',
} as const;

function SearchStatus({ id, version }: { id: string; version: number }) {
  const q = useQuery({
    queryKey: ['file-search-status', id, version],
    queryFn: ({ signal }) => api.get<{ status: keyof typeof searchStatus }>(`/api/files/${id}/search-status`, { signal }),
    gcTime: 0, retry: false,
    refetchInterval: query => ['pending', 'ocr_pending'].includes(query.state.data?.status ?? '') ? 10000 : false,
  });
  return q.data && !q.isError ? <p className="mb-2 text-sm" role="status">{t(searchStatus[q.data.status])}</p> : null;
}
