import { Check, Link2 } from 'lucide-react';
import type { LinkedItemDto } from '@werft/contracts';
import { ICON, useOpen } from '../project/Linked.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { t, type MessageKey } from '../../i18n/index.js';

/** ADR 0216: Aufgaben mit Schlüssel, Kommentare über ihre Aufgabe – so bleibt erkennbar, worum es geht */
function label(x: LinkedItemDto, key: string | undefined) {
  if (x.kind === 'comment') return t('jorigin.commentOf', { title: x.taskTitle ?? x.title });
  return x.kind === 'task' && x.number && key ? `${key}-${x.number} · ${x.title}` : x.title;
}

/** Herkunft eines Eintrags („Aus Aufgabe …“) – deutlich unter dem Kopf, öffnet die Quelle */
export function JournalOrigin({ projectId, items = [] }: { projectId: string; items?: LinkedItemDto[] }) {
  const open = useOpen(projectId, 'journal');
  const key = useProjectSnapshot(projectId).data?.project.key;
  const x = items.find((l) => l.relation === 'origin');
  if (!x) return null;
  const Icon = ICON[x.kind] ?? Link2;
  return (
    <button type="button" data-journal-origin={x.kind} onClick={() => open(x)} title={`${t(`jorigin.from.${x.kind}` as MessageKey)} ${label(x, key)}`}
      className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg bg-zinc-50 px-3 text-left text-xs text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:bg-zinc-800">
      <Icon className="size-3.5 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
      <span className="shrink-0 font-medium">{t(`jorigin.from.${x.kind}` as MessageKey)}</span>
      <span className={`min-w-0 truncate ${x.done ? 'line-through decoration-zinc-400' : ''}`}>{label(x, key)}</span>
      {x.done && <Check className="size-3.5 shrink-0 text-emerald-600" aria-label={t('jorigin.done')} />}
    </button>
  );
}

/** Weitere Verknüpfungen mit Art (Symbol), bei Aufgaben mit Schlüssel; `withOrigin` zeigt die Herkunft zuerst */
export function JournalLinks({ projectId, items = [], onMore, withOrigin = false }: { projectId: string; items?: LinkedItemDto[]; onMore?: () => void; withOrigin?: boolean }) {
  const open = useOpen(projectId, 'journal');
  const key = useProjectSnapshot(projectId).data?.project.key;
  const rest = items.filter((x) => x.relation !== 'origin');
  if (!rest.length && !(withOrigin && items.length)) return null;
  return (
    <div className="space-y-2" data-journal-links="">
      {withOrigin && <JournalOrigin projectId={projectId} items={items} />}
      {!!rest.length && <div className="flex flex-wrap gap-2">
        {rest.slice(0, 3).map((x) => {
          const Icon = ICON[x.kind] ?? Link2;
          return (
            <button key={`${x.kind}:${x.id}`} type="button" title={`${t(`link.kind.${x.kind}` as MessageKey)}: ${label(x, key)}`} onClick={() => open(x)} className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-600 hover:border-teal-500 hover:text-teal-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
              <Icon className="size-3.5 shrink-0" aria-label={t(`link.kind.${x.kind}` as MessageKey)} role="img" />
              <span className={`truncate ${x.done ? 'line-through decoration-zinc-400' : ''}`}>{label(x, key)}</span>
            </button>
          );
        })}
        {rest.length > 3 && onMore && <button type="button" className="min-h-11 rounded-lg px-2 text-xs text-[var(--color-accent-text)]" onClick={onMore}>{t('journal.linksMore', { n: rest.length - 3 })}</button>}
      </div>}
    </div>
  );
}
