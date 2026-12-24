import type { ComponentType, ReactNode } from 'react';

/**
 * Common subgroup for files and relationships: grey border, white lines of content. Within a detail section h4,
 * otherwise h3; empty groups are hidden by the caller.
 */
export const contentItemClass = 'rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-950';
export function ContentGroup({ title, icon: Icon, count, actions, level = 4, children, ...data }: {
  title: string; icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; count?: number;
  actions?: ReactNode; level?: 3 | 4; children: ReactNode;
} & { [k: `data-${string}`]: string }) {
  const Heading = level === 3 ? 'h3' : 'h4';
  return <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-900" {...data}>
    <div className="flex flex-wrap items-center gap-2">
      <Heading className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold"><Icon className="size-4 shrink-0 text-zinc-500" aria-hidden /><span className="break-words">{title}</span>{count !== undefined && <span className="text-xs font-normal text-zinc-500">{count}</span>}</Heading>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {children}
  </div>;
}
