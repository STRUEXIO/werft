import '../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, CloudOff, Loader2, PencilLine, RefreshCw } from 'lucide-react';
import { t } from '../i18n/index.js';
import { hideOp, useContentStatus, type Aggregate } from '../platform/saveStatus.js';
import { CopyButton, DiscardButton } from './SaveActions.js';
import { Popover } from './Popover.js';
import { Button } from './ui.js';

const ICON: Record<Aggregate, typeof Check | null> = {
  idle: null,
  dirty: PencilLine,
  saving: Loader2,
  saved: Check,
  pending: RefreshCw,
  offline: CloudOff,
  'local-only': AlertTriangle,
  failed: AlertTriangle,
  conflict: AlertTriangle,
};

/**
 * Briefing "Sidebars" S3 (ADR 0175): Storage status in fixed head - describes own changes to the opened content
 * (not "online"). Space is reserved (nothing jumps), wording + icon (never just color). Success without toast.
 * In the event of errors / conflicts, one click opens the affected actions with reason and appropriate action.
 */
/** `dense` (ADR 0223): small under the key in the single-line head – space remains reserved, wording remains */
export function SaveStatus({ contentKey, onReview, dense }: { contentKey: string; onReview?: () => void; dense?: boolean }) {
  const s = useContentStatus(contentKey);
  const [open, setOpen] = useState(false);
  // Announcement only when state changes (not at every button press): aria-live on the text is sufficient
  const Icon = ICON[s.state];
  const text = t(`save.${s.state}`);
  const tone =
    s.state === 'failed' || s.state === 'conflict' || s.state === 'local-only'
      ? 'text-red-700 dark:text-red-400'
      : s.state === 'pending' || s.state === 'offline' || s.state === 'dirty'
        ? 'text-amber-800 dark:text-amber-300'
        : s.state === 'saved'
          ? 'text-emerald-700 dark:text-emerald-400'
          : 'text-zinc-500';
  // Short hook change: “Saved” emphasize a moment
  const [flash, setFlash] = useState(false);
  const prev = useRef(s.state);
  useEffect(() => {
    if (prev.current !== 'saved' && s.state === 'saved') {
      setFlash(true);
      const id = setTimeout(() => setFlash(false), 900);
      prev.current = s.state;
      return () => clearTimeout(id);
    }
    prev.current = s.state;
  }, [s.state]);
  const body = (
    <span className={`inline-flex items-center gap-1 text-xs ${dense ? 'min-w-0 min-h-5 sm:min-w-[9.5rem]' : 'min-w-[9.5rem] min-h-11 sm:min-h-9'} ${tone}`} data-save-status={s.state}>
      <span className={`grid size-4 shrink-0 place-items-center ${dense && !Icon ? 'hidden' : ''}`} aria-hidden>
        {Icon && <Icon className={`size-4 ${s.state === 'saving' ? 'motion-safe:animate-spin' : ''} ${flash ? 'motion-safe:scale-125 transition-transform' : ''}`} />}
      </span>
      <span role="status" aria-live="polite" className="truncate">
        {text}
      </span>
    </span>
  );
  if (!s.problems.length && s.state !== 'pending' && s.state !== 'offline' && s.state !== 'local-only') return body;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('save.details')}
      anchor={
        <button type="button" onClick={() => setOpen(true)} className="rounded-lg px-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={`${text} – ${t('save.details')}`} data-save-status-open="">
          {body}
        </button>
      }
    >
      {open && (
        <div className="max-w-xs space-y-2 text-sm" data-save-problems="">
          {s.state === 'offline' && <p>{t('save.offlineHint')}</p>}
          {s.state === 'pending' && <p>{t('save.pendingHint')}</p>}
          {s.state === 'local-only' && <p>{t('save.localOnlyHint')}</p>}
          {s.unsafe
            .filter((p) => p.copy && !s.problems.includes(p))
            .map((p) => (
              <div key={p.id} className="flex flex-wrap gap-1" data-save-unsafe={p.id}>
                <CopyButton op={p} />
                <DiscardButton contentKey={contentKey} op={p} />
              </div>
            ))}
          {s.problems.map((p) => (
            <div key={p.id} className="space-y-1 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800" data-save-problem={p.id}>
              <p className="font-medium">{t(p.state === 'conflict' ? 'save.problemConflict' : 'save.problemFailed', { what: p.label })}</p>
              {p.reason && <p className="text-zinc-600 dark:text-zinc-400">{p.reason}</p>}
              <div className="flex flex-wrap gap-1">
                {p.retry && (
                  <Button variant="ghost" onClick={() => (setOpen(false), p.retry!())}>
                    {t('save.retry')}
                  </Button>
                )}
                {p.copy && <CopyButton op={p} />}
                {onReview && (
                  <Button variant="ghost" onClick={() => (setOpen(false), onReview())}>
                    {t('save.review')}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => hideOp(contentKey, p.id)}>
                  {t('save.dismiss')}
                </Button>
                {p.durable === false && <DiscardButton contentKey={contentKey} op={p} />}
              </div>
            </div>
          ))}
        </div>
      )}
    </Popover>
  );
}
