import { Lightbulb, X } from 'lucide-react';
import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';
import { answer, holdHint, type ActiveHint } from './hints.js';

/**
 * AF08: ruhige Hinweiszone unten rechts (am Handy über der Hinweisleiste). Kein Fokus-Diebstahl: wird vorgelesen
 * (status), bleibt stehen, solange Zeiger oder Fokus darauf sind. Drei Antworten: tun, „Nicht jetzt“, „Solche Hinweise
 * ausschalten“.
 */
export default function HintCard({ hint }: { hint: ActiveHint }) {
  return (
    <div
      role="status"
      aria-label={t('hints.region')}
      data-hint={hint.kind}
      onPointerEnter={() => holdHint(true)}
      onPointerLeave={() => holdHint(false)}
      onFocus={() => holdHint(true)}
      onBlur={() => holdHint(false)}
      // R156-08: über fixierten Aktionsleisten
      style={{ marginBottom: 'var(--werft-bottom-bar, 0px)' }}
      className="hint-in fixed inset-x-2 bottom-20 z-30 mx-auto max-w-sm rounded-xl border border-zinc-200 bg-white p-3 text-sm shadow-lg sm:inset-x-auto sm:right-4 sm:bottom-4 sm:mx-0 dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="flex items-start gap-2">
        <Lightbulb className="mt-0.5 size-4 shrink-0 text-[var(--color-accent-text)]" aria-hidden />
        <p className="min-w-0 flex-1">{hint.text()}</p>
        <button type="button" onClick={() => void answer('later')} aria-label={t('hints.later')} className="-m-1 rounded p-1 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1 pl-6">
        <button type="button" onClick={() => void answer('act')} className="min-h-9 rounded-lg bg-[var(--color-accent)] px-3 font-medium text-white hover:opacity-90">
          {hint.action.label()}
        </button>
        <button type="button" onClick={() => void answer('later')} className="min-h-9 rounded-lg px-2 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800">
          {t('hints.later')}
        </button>
        <button type="button" onClick={() => void answer('off')} className="min-h-9 rounded-lg px-2 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          {t('hints.off')}
        </button>
      </div>
    </div>
  );
}
