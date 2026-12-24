import { lazy, Suspense, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { FilePlus2 } from 'lucide-react';
import type { ProjectMemberDto, SectionDto, TaskListDto, TaskStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { useRights } from '../../platform/rights.js';
import { Button } from '../../ui/ui.js';
import type { DetailOpen } from './Pickers.js';
import { listName } from './structureActions.js';
import { isKabaPackage, openTaskImport } from '../import/store.js';

const TaskFromFiles = lazy(() => import('./TaskFromFiles.js').then(m => ({ default: m.TaskFromFiles })));
export interface FileTaskTarget { listId: string; sectionId: string | null; statusId?: string }

/** Only native files: dnd-kit and drag text remain unaffected. Own state does not rewrite lines. */
export function TaskFileDrop({ projectId, lists, sections, statuses, members, onOpen, children }: {
  projectId: string; lists: TaskListDto[]; sections: SectionDto[]; members: ProjectMemberDto[];
  /** In the board, the destination column specifies the status, and without the status list, the list view applies. */
  statuses?: TaskStatusDto[];
  onOpen: DetailOpen; children: ReactNode;
}) {
  const rights = useRights();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState<FileTaskTarget | null>(null);
  const [draft, setDraft] = useState<{ files: File[]; target: FileTaskTarget } | null>(null);
  const available = lists.filter(l => !l.id.startsWith('tmp-'));
  const columns = statuses?.filter(s => !s.id.startsWith('tmp-'));
  const initialColumns = columns?.filter(s => (s.listId ?? null) === (available[0]?.ownWorkflow ? available[0].id : null));
  const defaultStatus = initialColumns?.find(s => s.category !== 'done') ?? initialColumns?.[0];
  const enabled = rights.edit && available.length > 0 && (!columns || !!defaultStatus);

  function target(e: DragEvent<HTMLDivElement>): FileTaskTarget | null {
    // React portals bubbling through the component tree: windows are never part of the list’s shelf.
    if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target) || e.target.closest('[role="dialog"]')) return null;
    const listId = e.target.closest<HTMLElement>('[data-file-task-list]')?.dataset.fileTaskList;
    const list = available.find(l => l.id === listId) ?? available[0];
    if (!list || (listId && list.id !== listId)) return null;
    const sectionId = e.target.closest<HTMLElement>('[data-file-task-section]')?.dataset.fileTaskSection;
    const statusId = columns ? e.target.closest<HTMLElement>('[data-status-id]')?.dataset.statusId : undefined;
    const listColumns = columns?.filter(s => (s.listId ?? null) === (list.ownWorkflow ? list.id : null));
    const status = statusId ? listColumns?.find(s => s.id === statusId) : listColumns?.find(s => s.category !== 'done') ?? listColumns?.[0];
    if (columns && !status) return null;
    return { listId: list.id, sectionId: sections.some(s => s.id === sectionId && s.listId === list.id) ? sectionId! : null, ...(status ? { statusId: status.id } : {}) };
  }
  /** ADR 0273: a KaBa project package does not become a task, but opens the board import */
  async function take(files: File[], to: FileTaskTarget) {
    if (files.length === 1 && !rights.guest && (await isKabaPackage(files[0]!))) openTaskImport({ projectId, listId: to.listId, kabaFile: files[0] });
    else setDraft({ files, target: to });
  }
  const isFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  const hoverList = available.find(l => l.id === over?.listId);
  const name = over && (columns?.find(s => s.id === over.statusId)?.name ?? sections.find(s => s.id === over.sectionId)?.name ?? (hoverList ? listName(hoverList) : ''));

  return <div className="relative" data-task-file-drop=""
    onDragOver={e => {
      if (!isFiles(e) || !target(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = enabled && !draft ? 'copy' : 'none';
      if (!enabled || draft) return;
      const next = target(e)!;
      setOver(old => old?.listId === next.listId && old.sectionId === next.sectionId && old.statusId === next.statusId ? old : next);
    }}
    onDragLeave={e => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setOver(null); }}
    onDrop={e => {
      if (!isFiles(e)) return;
      const to = target(e);
      if (!to) return;
      e.preventDefault(); e.stopPropagation(); setOver(null);
      if (enabled && !draft && e.dataTransfer.files.length) void take(Array.from(e.dataTransfer.files), to);
    }}>
    {over && <div className="pointer-events-none absolute inset-0 z-10 rounded-xl border-2 border-dashed border-[var(--color-accent)] bg-[var(--color-accent)]/5" aria-hidden>
      <div className="sticky top-20 mx-auto w-fit max-w-full rounded-lg bg-white px-4 py-3 text-sm font-medium shadow dark:bg-zinc-900">{t('fileTask.drop', { name: name ?? '' })}</div>
    </div>}
    {children}
    {enabled && <div className="mt-2">
      <input ref={input} type="file" multiple className="hidden" aria-label={t('fileTask.choose')} onChange={e => {
        const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = '';
        if (files.length && !draft) void take(files, { listId: available[0]!.id, sectionId: null, ...(defaultStatus ? { statusId: defaultStatus.id } : {}) });
      }} />
      <Button variant="ghost" onClick={() => input.current?.click()}><FilePlus2 className="size-4" aria-hidden />{t('fileTask.choose')}</Button>
    </div>}
    {draft && <Suspense fallback={<p role="status">{t('common.loading')}</p>}><TaskFromFiles
      projectId={projectId} initial={draft} lists={available} sections={sections} statuses={columns} members={members}
      onClose={() => setDraft(null)} onOpen={onOpen} canEdit={rights.edit}
    /></Suspense>}
  </div>;
}
