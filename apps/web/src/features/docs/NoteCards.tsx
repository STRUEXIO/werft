import { ContentDragItem } from '../areas/ContentAreaDrag.js';
import { ContentMoveMenu } from '../areas/ContentAreaMenuItem.js';
import '../../i18n/deLazy.js';
import { useQuery } from '@tanstack/react-query';
import { FileText, Home, Pin } from 'lucide-react';
import type { PageDto, ProjectSnapshotDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { usePins } from '../../platform/queries.js';
import { Avatar } from '../../ui/ViewSwitch.js';

/**
 * ADR 0250: Notizen als Karten, solange keine Seite offen ist – Startseite und Angeheftetes zuerst, dann zuletzt
 * Bearbeitetes. Jede Karte zeigt die ersten Zeilen (vom Server gekürzt, nur sichtbare Seiten), Ablage im Baum,
 * Schlagwörter, wer zuletzt bearbeitet hat und wann.
 */
export function NoteCards({ snapshot, pages, home, onOpen }: { snapshot: ProjectSnapshotDto; pages: PageDto[]; home: string | null; onOpen: (id: string) => void }) {
  const pid = snapshot.project.id;
  const pins = usePins(pid);
  const ex = useQuery({ queryKey: ['p', pid, 'pages', 'excerpts'], queryFn: () => api.get<{ items: { pageId: string; excerpt: string }[] }>(`/api/projects/${pid}/pages/excerpts`), staleTime: 30_000 });
  const excerpt = new Map((ex.data?.items ?? []).map((x) => [x.pageId, x.excerpt]));
  const pinned = new Set((pins.data?.items ?? []).filter((x) => x.kind === 'page').map((x) => x.targetId));
  const byId = new Map(pages.map((p) => [p.id, p]));
  const members = new Map(snapshot.members.map((m) => [m.userId, m]));
  const rank = (p: PageDto) => (p.id === home ? 0 : pinned.has(p.id) ? 1 : 2);
  const sorted = [...pages].sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
  const path = (p: PageDto) => {
    const out: string[] = [];
    let cur = p.parentId ? byId.get(p.parentId) : undefined;
    while (cur && out.length < 3) {
      out.unshift(cur.title || t('docs.untitled'));
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return out.join(' › ');
  };
  return (
    <div className="space-y-3 p-1" data-note-cards="">
      <h2 className="text-base font-semibold">
        {t('docs.cardsTitle')} <span className="ml-1 font-normal text-zinc-500 tabular-nums">{pages.length}</span>
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
        {sorted.map((p) => {
          const by = p.updatedBy ? members.get(p.updatedBy) : undefined;
          const byName = by?.name ?? p.updatedByLink ?? null;
          const where = path(p);
          const text = excerpt.get(p.id);
          return (
            <ContentDragItem content={{ kind: 'page', projectId: pid, item: p }} key={p.id} className="relative">
              <button type="button" onClick={() => onOpen(p.id)} className="group flex h-full w-full flex-col gap-2 rounded-2xl border border-zinc-200 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md motion-reduce:transform-none dark:border-zinc-800 dark:bg-zinc-950" data-note-card={p.id}>
                <span className="flex items-start gap-2">
                  <FileText className="mt-0.5 size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 block font-semibold break-words group-hover:underline">{p.title || t('docs.untitled')}</span>
                    {where && <span className="block truncate text-xs text-zinc-500">{where}</span>}
                  </span>
                  {p.id === home ? (
                    <Home className="size-4 shrink-0 text-zinc-400" aria-label={t('docs.homeBadge')} />
                  ) : pinned.has(p.id) ? (
                    <Pin className="size-4 shrink-0 text-zinc-400" aria-label={t('docs.pinnedBadge')} />
                  ) : null}
                </span>
                <span className={`line-clamp-3 block text-sm ${text ? 'text-zinc-600 dark:text-zinc-400' : 'text-zinc-400 italic'}`} data-note-excerpt="">
                  {text ?? t('docs.noExcerpt')}
                </span>
                {p.tags.length > 0 && (
                  <span className="flex flex-wrap gap-1">
                    {p.tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        #{tag}
                      </span>
                    ))}
                  </span>
                )}
                <span className="mt-auto flex items-center gap-2 pt-1 pr-8 mr-6 text-xs text-zinc-500">
                  {byName && <Avatar name={byName} src={by?.image ?? null} size="sm" />}
                  <span className="truncate">{byName ? t('docs.editedBy', { name: byName, when: formatWhen(p.updatedAt) }) : formatWhen(p.updatedAt)}</span>
                </span>
              </button>
              <ContentMoveMenu content={{ kind: 'page', projectId: pid, item: p }} />
            </ContentDragItem>
          );
        })}
      </ul>
    </div>
  );
}
