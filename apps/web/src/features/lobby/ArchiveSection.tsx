import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Archive } from 'lucide-react';
import type { ProjectCardDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useProjectCards } from '../../platform/queries.js';
import { Button } from '../../ui/ui.js';

/** ADR 0122: archivierte Projekte – aufklappbar, mit „Wiederherstellen“ für die Leitung */
export function ArchiveSection({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const archived = useProjectCards(workspaceId, true);
  const items = archived.data?.items.filter((p) => !p.template) ?? [];
  if (!items.length) return null;
  async function restore(p: ProjectCardDto) {
    await api.patch(`/api/projects/${p.id}`, { opId: newOpId(), expectedVersion: p.version, patch: { archived: false } });
    void queryClient.invalidateQueries({ queryKey: keys.projectCards(workspaceId) });
    void queryClient.invalidateQueries({ queryKey: keys.projectCards(workspaceId, true) });
  }
  return (
    <section className="space-y-2 pt-2" data-lobby-archive="">
      <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} className="flex min-h-11 items-center gap-2 text-sm font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
        <Archive className="size-4" aria-hidden /> {t('lobby.archive', { n: items.length })}
      </button>
      {open && (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((p) => (
            <li key={p.id} className="flex items-center gap-2 rounded-xl border border-zinc-200 px-3 py-2 dark:border-zinc-800" data-archived-card={p.name}>
              <Link to="/p/$projectId" params={{ projectId: p.id }} className="min-w-0 flex-1 truncate hover:underline">
                {p.name}
              </Link>
              {p.role === 'lead' && (
                <Button variant="ghost" onClick={() => void restore(p)}>
                  {t('archive.restore')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

