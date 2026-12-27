import { Check } from 'lucide-react';
import type { AgentPanel } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { Avatar, DailyUsage } from './AgentOverview.js';

export function AgentChoice({
  agents,
  selected,
  query = '',
  locked = false,
  busy = false,
  hint,
  automaticLabel,
  unavailable,
  choose,
}: {
  hint?: string;
  automaticLabel?: (agent: AgentPanel['agents'][number]) => string;
  unavailable?: (agent: AgentPanel['agents'][number]) => boolean;
  agents: AgentPanel['agents'];
  selected?: string;
  query?: string;
  locked?: boolean;
  busy?: boolean;
  choose: (id: string) => void;
}) {
  const options = agents.filter((a) => a.confirmed && (a.name + ' ' + a.role).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  if (!options.length) return null;
  const restricted = agents.some((a) => a.id === selected && !a.canStart);
  return (
    <section className="mt-2 border-t pt-3">
      <h3 className="text-sm font-semibold">{t('agents.choice')}</h3>
      <p className="my-1 text-xs text-zinc-600 dark:text-zinc-300">
        {hint ??
          t(locked ? 'agents.locked' : restricted ? 'agents.only' : options.some((a) => a.startOnAssign) ? 'agents.autoChoice' : 'agents.noStart')}
      </p>
      {options.map((a) => (
        <button
          type="button"
          key={a.id}
          aria-pressed={a.id === selected}
          disabled={busy || locked || restricted || !a.canStart || (a.startOnAssign && a.id !== selected && unavailable?.(a))}
          onClick={() => choose(a.id)}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg p-2 text-left hover:bg-zinc-100 aria-pressed:bg-orange-50 disabled:opacity-60 dark:hover:bg-zinc-800 dark:aria-pressed:bg-orange-950"
        >
          <Avatar icon={a.icon} />
          <span className="min-w-0 flex-1">
            <strong className="block truncate">{a.name}</strong>
            <span className="block text-xs">
              {t('agents.ai')}
              {a.role && ' · ' + a.role}
              {a.leadOnly && ' · ' + t('agents.only')}
            </span>
            <DailyUsage agent={a} />
            {a.startOnAssign && a.id !== selected && (
              <span className="block break-words text-xs font-semibold text-amber-800 dark:text-amber-200">
                {t(unavailable?.(a) ? 'agents.autoBlocked' : 'agents.autoWarning')} {automaticLabel?.(a)}
              </span>
            )}
          </span>
          {a.id === selected && <Check aria-hidden className="size-5 text-accent" />}
        </button>
      ))}
    </section>
  );
}
