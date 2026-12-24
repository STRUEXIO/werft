import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { FolderOpen, Link2Off, MessageSquare, Plus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../platform/api.js';
import { formatBytes } from '@werft/domain';
import type { FileDto, TaskDto, TaskFeedbackDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { LinkState, useLinkedItems } from '../project/Linked.js';
import { useProjectSnapshot, useSearch, useTaskFiles } from '../../platform/queries.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input } from '../../ui/ui.js';
import { findCachedFile, linkFile } from './fileActions.js';
import { rememberReturn } from '../../platform/returnPath.js';
import { clock } from './clock.js';

/**
 * Dateien aus der Ablage an einer Aufgabe (Paket P11). Nur wenn die Ablage zugeschaltet ist; ohne Verknüpfungen nur
 * der Knopf „Aus der Ablage“ (Regel R2). Anhänge direkt an der Aufgabe bleiben, wie sie sind (Regel R5).
 */
export function TaskFiles({ task }: { task: TaskDto }) {
  const q = useTaskFiles(task.projectId, task.id, true);
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);
  const items = q.data?.items ?? [];
  const tools = useProjectSnapshot(task.projectId).data?.project.tools ?? [];
  const linked = useLinkedItems(task.projectId, { kind: 'task', id: task.id }, tools).items;
  const rel = new Map(linked.filter((x) => x.kind === 'file').map((x) => [x.id, x]));
  // F01: Rückweg zur Aufgabe (samt Werkzeug dahinter) merken
  const open = (f: FileDto) => {
    rememberReturn(task.projectId);
    void navigate({ to: '/p/$projectId/dateien', params: { projectId: task.projectId }, search: { ...(f.folderId ? { ordner: f.folderId } : {}), datei: f.id } });
  };
  return (
    <section aria-label={t('files.ofTask')} className="space-y-1">
      {items.length > 0 && <h3 className="text-sm font-medium">{t('files.ofTask')}</h3>}
      {items.length > 0 && (
        <ul>
          {items.map((f) => {
            // W11: Beziehung (entstanden aus Rückmeldung / zur Prüfung) und Zustand (Fassung, Abnahme) wie überall
            const l = rel.get(f.id);
            return (
              <li key={f.id} className="flex items-center gap-2">
                <FolderOpen className="size-4 shrink-0 text-zinc-500" aria-hidden />
                <button type="button" data-linked="file" data-relation={l?.relation ?? undefined} onClick={() => open(f)} className="min-h-10 min-w-0 flex-1 text-left text-sm hover:underline">
                  {l?.relation && (
                    <span className="block text-xs text-zinc-500">
                      {t(`link.rel.${l.relation}` as MessageKey)}
                      {l.viaFeedback ? ` · ${t('link.viaFeedback', { n: l.viaFeedback })}` : ''}
                    </span>
                  )}
                  <span className="block truncate">{f.name}</span>
                  {l && <LinkState item={l} />}
                </button>
                <span className="text-xs text-zinc-500">{formatBytes(f.size)}</span>
                <button
                  type="button"
                  onClick={() => linkFile(f, task.id, false)}
                  aria-label={t('files.unlink', { name: f.name })}
                  className="grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Link2Off className="size-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Button variant="ghost" onClick={() => setPicking(true)}>
        <Plus className="size-4" aria-hidden /> {t('files.fromStore')}
      </Button>
      <Picker task={task} linked={items} open={picking} onClose={() => setPicking(false)} />
    </section>
  );
}

function Picker({ task, linked, open, onClose }: { task: TaskDto; linked: FileDto[]; open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const found = useSearch(q);
  const ids = new Set(linked.map((f) => f.id));
  const hits = (found.data?.files ?? []).filter((f) => f.projectId === task.projectId);
  return (
    <Sheet open={open} onClose={onClose} title={t('files.fromStore')}>
      <div className="space-y-3">
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('files.searchStore')} aria-label={t('files.searchStore')} />
        {q.trim().length >= 2 && !hits.length && !found.isPending && <p className="text-sm text-zinc-500">{t('files.noHits')}</p>}
        <ul className="space-y-0.5">
          {hits.map((f) => {
            const on = ids.has(f.id);
            return (
              <li key={f.id}>
                <button
                  type="button"
                  disabled={on}
                  onClick={() => {
                    linkFile(findCachedFile(f.projectId, f.id) ?? ({ id: f.id, projectId: f.projectId, taskIds: [] } as unknown as FileDto), task.id, true);
                    onClose();
                  }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800"
                >
                  <FolderOpen className="size-4 text-zinc-500" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  {on && <span className="text-xs text-zinc-500">{t('files.alreadyLinked')}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Sheet>
  );
}

/**
 * Abnahme 0.58 F02: Anlässe der Aufgabe – Rückmeldungen an Dateien, die ihr zugeordnet sind (je Rückmeldung mit Datei,
 * Fassung und Stand). Ein Klick öffnet genau diese Rückmeldung im Datei-Arbeitsplatz; der Rückweg führt hierher.
 */
/** ADR 0340: the marked spot on an image (plan, photo) – a small preview with the pin, like on the plan */
function SpotPreview({ item: x }: { item: TaskFeedbackDto }) {
  const a = x.anchor!;
  return (
    <span className="relative mt-2 block w-full max-w-72 overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-700" data-feedback-spot={x.id}>
      <img src={`/api/files/${x.fileId}/download?size=640&inline=1${x.versionId ? `&version=${x.versionId}` : ''}`} alt={t('feedback.spotOf', { name: x.fileName })} loading="lazy" className="block w-full" />
      {a.w !== undefined && a.h !== undefined && <span aria-hidden className="absolute rounded border-2 border-red-600 bg-red-500/10" style={{ left: `${a.x! * 100}%`, top: `${a.y! * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%` }} />}
      <span aria-hidden className="absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-600 shadow ring-2 ring-white" style={{ left: `${a.x! * 100}%`, top: `${a.y! * 100}%` }} />
    </span>
  );
}

export function TaskFeedback({ task }: { task: TaskDto }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ['p', task.projectId, 'taskfeedback', task.id],
    queryFn: () => api.get<{ items: TaskFeedbackDto[] }>(`/api/tasks/${task.id}/feedback`),
    enabled: !task.id.startsWith('tmp-'),
    staleTime: 15_000,
  });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section aria-label={t('feedback.ofTask')} data-task-feedback="" className="space-y-1">
      <h3 className="text-sm font-medium">{t('feedback.ofTask')}</h3>
      <ul>
        {items.map((x) => (
          <li key={x.id}>
            <button
              type="button"
              data-feedback={x.id}
              onClick={() => {
                rememberReturn(task.projectId);
                void navigate({ to: '/p/$projectId/dateien', params: { projectId: task.projectId }, search: { ...(x.folderId ? { ordner: x.folderId } : {}), datei: x.fileId, rueckmeldung: x.id } });
              }}
              className="flex min-h-11 w-full items-start gap-2 rounded-lg px-1 py-1 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900"
            >
              <MessageSquare className={`mt-0.5 size-4 shrink-0 ${x.state === 'open' ? 'text-amber-600' : 'text-emerald-600'}`} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block break-words">„{x.excerpt}“</span>
                <span className="block text-xs text-zinc-500">{t('feedback.meta', { name: x.fileName, n: x.versionNumber, state: t(x.state === 'open' ? 'feedback.open' : 'feedback.resolved') })}{x.anchor?.page ? ` · ${t('feedback.page', { page: x.anchor.page })}` : ''}{x.anchor?.t !== undefined ? ` · ${t('feedback.time', { time: clock(x.anchor.t) })}` : ''}</span>
                {x.anchor && x.anchor.x !== undefined && x.anchor.y !== undefined && x.mime?.startsWith('image/') && <SpotPreview item={x} />}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
