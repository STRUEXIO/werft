import '../../i18n/deLazy.js';
import { lazy, Suspense, useState } from 'react';
import { CheckSquare, Download, FileText, Square } from 'lucide-react';
import type { PublicShareDto, SharedTaskFile } from '@werft/contracts';
import { formatBytes } from '@werft/domain';
import { formatDue, formatWhen, t } from '../../i18n/index.js';
import { Card } from '../../ui/ui.js';
const SharedTaskMedia = lazy(() => import('./SharedTaskMedia.js'));

/** Wird unverändert in der Empfängervorschau und auf dem öffentlichen Link verwendet. */
export function SharedTask({ task }: { task: NonNullable<PublicShareDto['task']> }) {
  const [file, setFile] = useState<SharedTaskFile | null>(null);
  const checks = (items: { text: string; done: boolean }[]) => <ul className="space-y-2 text-sm">{items.map((item, i) => <li key={i} className="flex items-start gap-2">
    {item.done ? <CheckSquare className="mt-0.5 size-4 shrink-0" aria-label={t('share.done')} /> : <Square className="mt-0.5 size-4 shrink-0 text-zinc-400" aria-label={t('share.open')} />}
    <span className={`min-w-0 break-words ${item.done ? 'text-zinc-500 line-through' : ''}`}>{item.text}</span>
  </li>)}</ul>;
  return <div className="space-y-4" data-shared-task="">
    <Card>
      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-zinc-500">{t('task.status')}</dt><dd className="font-medium break-words">{task.done ? '✓ ' : ''}{task.status}</dd></div>
        {task.startDate && <div><dt className="text-zinc-500">{t('table.col.start')}</dt><dd>{formatDue(task.startDate)}</dd></div>}
        {task.dueDate && <div><dt className="text-zinc-500">{t('task.dueDate')}</dt><dd>{formatDue(task.dueDate)}</dd></div>}
        {task.properties?.map((p, i) => <div key={i} className="min-w-0"><dt className="text-zinc-500 break-words">{p.name}</dt><dd className="whitespace-pre-wrap break-words">{p.value}</dd></div>)}
        {!!task.assignees?.length && <div><dt className="text-zinc-500">{t('share.task.people')}</dt><dd className="break-words">{task.assignees.join(', ')}</dd></div>}
      </dl>
      {!!task.labels?.length && <div className="mt-4 flex flex-wrap gap-2">{task.labels.map((l, i) => <span key={i} className="max-w-full rounded-lg bg-zinc-100 px-2 py-1 text-xs break-words dark:bg-zinc-800">{l}</span>)}</div>}
      {task.description && <p className="mt-4 whitespace-pre-wrap break-words text-sm">{task.description}</p>}
    </Card>
    {!!task.checklist.length && <Card><h2 className="mb-3 font-semibold">{t('checklist.title')}</h2>{checks(task.checklist)}</Card>}
    {!!task.files?.length && <Card><h2 className="mb-3 font-semibold">{t('share.task.files')}</h2><ul className="space-y-2">{task.files.map(f => <li key={f.id} className="flex min-w-0 items-center gap-2 rounded-xl border border-zinc-200 p-2 dark:border-zinc-700">
      <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left" onClick={() => setFile(f)} aria-label={t('share.task.openFile', { name: f.name })}>
        {/^image\/(png|jpeg|gif|webp|avif)$/.test(f.mime) ? <img loading="lazy" src={f.previewUrl} alt="" className="size-14 shrink-0 rounded-lg object-cover" /> : <FileText className="size-8 shrink-0 text-zinc-400" aria-hidden />}
        <span className="min-w-0"><span className="block break-words text-sm font-medium">{f.name}</span><span className="text-xs text-zinc-500">{formatBytes(f.size)}</span></span>
      </button><a className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" href={f.downloadUrl} aria-label={t('share.task.downloadFile', { name: f.name })}><Download className="size-4" aria-hidden /></a>
    </li>)}</ul></Card>}
    {!!task.subtasks?.length && <Card><h2 className="mb-3 font-semibold">{t('share.task.subtasks')}</h2>{checks(task.subtasks.map(s => ({ text: `${s.title} · ${s.status}${s.dueDate ? ` · ${formatDue(s.dueDate)}` : ''}`, done: s.done })))}</Card>}
    {!!task.comments?.length && <Card><h2 className="mb-3 font-semibold">{t('share.task.comments')}</h2><ol className="space-y-4">{task.comments.map((c, i) => <li key={i}><p className="mb-1 text-xs text-zinc-500">{c.author ? `${c.author} · ` : ''}{formatWhen(c.at)}</p><p className="whitespace-pre-wrap break-words text-sm">{c.body}</p></li>)}</ol></Card>}
    {file && <Suspense fallback={<p role="status">{t('common.loading')}</p>}><SharedTaskMedia file={file} onClose={() => setFile(null)} /></Suspense>}
  </div>;
}
