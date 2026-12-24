import '../../i18n/deLazy.js';
import { lazy, Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CheckSquare, CircleDot, FileText, MessagesSquare, NotebookText, Pin } from 'lucide-react';
import type { ForMeDto, PinnedItemDto, ProjectDto, ProjectMemberDto } from '@werft/contracts';
import { formatDue, t, today } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { useMe, useNextSteps, useOverview } from '../../platform/queries.js';

// Getrennt geladen: Texte und Auswahlfenster der nächsten Schritte gehören nicht ins Startpaket
const NextSteps = lazy(() => import('./NextSteps.js').then((m) => ({ default: m.NextSteps })));

/**
 * Projektinsel W13: verständlicher erster Bildschirm für Gäste – worum es geht (Zweck), was ich darf und bis wann,
 * wichtige Inhalte (Angeheftetes, das ich sehen darf), meine nächsten Schritte (W12: Abnahmen, Rückmeldungen,
 * startklare und fällige Aufgaben) und meine übrigen offenen Aufgaben. Alles aus denselben, serverseitig geprüften
 * Lesewegen wie für Mitglieder – nie Hinweise auf Verborgenes.
 */
export function GuestStart({ project, members, onOpenTask }: { project: ProjectDto; members: ProjectMemberDto[]; onOpenTask: (id: string) => void }) {
  const guest = project.guest!;
  const meId = useMe().data?.user.id;
  const me = members.find((m) => m.userId === meId);
  const viaLink = !!me?.viaLink;
  const forMe = useQuery({ queryKey: ['p', project.id, 'for-me'], queryFn: () => api.get<ForMeDto>(`/api/projects/${project.id}/for-me`), staleTime: 30_000 });
  const steps = useNextSteps(project.id);
  const overview = useOverview(project.id, today());
  const inSteps = new Set((steps.data?.items ?? []).map((s) => s.target.id));
  const tasks = (forMe.data?.tasks ?? []).filter((x) => !inSteps.has(x.id));
  const pinnedTasks = overview.data?.pinned ?? [];
  const pinnedItems = overview.data?.items ?? [];
  const hasPinned = pinnedTasks.length + pinnedItems.length > 0;
  return (
    <section aria-label={t('guestStart.title')} data-guest-start="" className="mb-4 space-y-3 rounded-xl border border-zinc-200 bg-white p-3 text-sm dark:border-zinc-800 dark:bg-zinc-900">
      {project.purpose && <p className="text-base">{project.purpose}</p>}
      <p data-guest-bar="" className="text-zinc-600 dark:text-zinc-300">
        {t(`guestBar.${guest.access}`)}
        {guest.until && <span className="ml-1 font-medium">{t('guestBar.until', { date: formatDue(guest.until) })}</span>}
        {/* Gesamtabnahme 0.58: über einen Projektlink dabei – Name selbst angegeben, Link kann enden */}
        {viaLink && <span className="block text-xs text-zinc-500" data-guest-link="">{t('guestBar.viaLink', { name: me?.name ?? '' })}</span>}
      </p>
      {hasPinned && (
        <div data-guest-pinned="">
          <h2 className="flex items-center gap-1 text-sm font-semibold">
            <Pin className="size-4" aria-hidden /> {t('guestStart.important')}
          </h2>
          <ul className="mt-1 flex flex-wrap gap-x-4">
            {pinnedTasks.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => onOpenTask(x.id)} className="inline-flex min-h-11 items-center gap-2 text-left underline-offset-2 hover:underline">
                  <CheckSquare className="size-4 shrink-0 text-zinc-500" aria-hidden /> {x.title}
                </button>
              </li>
            ))}
            {pinnedItems.map((x) => (
              <li key={`${x.kind}:${x.id}`}>
                <PinnedLink projectId={project.id} item={x} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <Suspense fallback={null}>
        <NextSteps projectId={project.id} members={members} onOpenTask={onOpenTask} limit={5} title={t('guestStart.next')} bare />
      </Suspense>
      {tasks.length > 0 && (
        <div data-guest-tasks="">
          <h2 className="text-sm font-semibold">{t('guestStart.tasks')}</h2>
          <ul className="mt-1 space-y-0.5">
            {tasks.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => onOpenTask(x.id)} className="inline-flex min-h-11 items-center gap-2 text-left underline-offset-2 hover:underline">
                  <CircleDot className="size-4 shrink-0 text-zinc-500" aria-hidden /> {x.title}
                  {x.dueDate && <span className="text-zinc-500">· {formatDue(x.dueDate)}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PinnedLink({ projectId, item: x }: { projectId: string; item: PinnedItemDto }) {
  const cls = 'inline-flex min-h-11 items-center gap-2 underline-offset-2 hover:underline';
  if (x.kind === 'page')
    return (
      <Link to="/p/$projectId/notizen" params={{ projectId }} search={{ seite: x.id }} className={cls}>
        <NotebookText className="size-4 shrink-0 text-zinc-500" aria-hidden /> {x.title}
      </Link>
    );
  if (x.kind === 'file')
    return (
      <Link to="/p/$projectId/dateien" params={{ projectId }} search={{ ...(x.folderId ? { ordner: x.folderId } : {}), datei: x.id }} className={cls}>
        <FileText className="size-4 shrink-0 text-zinc-500" aria-hidden /> {x.title}
      </Link>
    );
  return (
    <Link to="/p/$projectId/gespraeche" params={{ projectId }} search={{ thema: x.id }} className={cls}>
      <MessagesSquare className="size-4 shrink-0 text-zinc-500" aria-hidden /> {x.title}
    </Link>
  );
}
