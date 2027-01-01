import { useSyncExternalStore } from 'react';
import { t } from '../i18n/index.js';
import { ConfirmDialog } from '../ui/Dialog.js';

type Review = { current: string; mine: string; apply: () => void };
const queue: Review[] = [];
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function notify() {
  listeners.forEach(listener => listener());
}

export function reviewTitle(review: Review) {
  queue.push(review);
  notify();
}

export function clearTitleReviews() {
  queue.length = 0;
  notify();
}

export function TitleReview() {
  const review = useSyncExternalStore(subscribe, () => queue[0]);
  if (!review) return null;
  return (
    <ConfirmDialog open requireChoice title={t('sync.titleConflict')} confirm={t('sync.keepMine')} cancel={t('sync.keepCurrent')}
      onConfirm={review.apply} onClose={() => {
        if (queue[0] === review) queue.shift();
        notify();
      }}>
      <p role="alert">{t('sync.compareTitles')}</p>
      <dl className="space-y-3">
        {([['sync.currentTitle', review.current], ['sync.myTitle', review.mine]] as const).map(([label, text]) => (
          <div key={label}>
            <dt className="mb-1 font-medium">{t(label)}</dt>
            <dd dir="auto" className="select-text rounded-lg bg-zinc-100 p-3 whitespace-pre-wrap [overflow-wrap:anywhere] dark:bg-zinc-800">{text}</dd>
          </div>
        ))}
      </dl>
    </ConfirmDialog>
  );
}
