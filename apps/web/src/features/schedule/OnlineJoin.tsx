import { Copy, Video } from 'lucide-react';
import { meetingLink } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';

/**
 * ADR 0231: Online participation readable instead of long address – “Join Microsoft Teams”, otherwise
 * “Participate online (page)”. Opens in a new window; copy for invitations. http(s) only (nothing else).
 */
export function OnlineJoin({ url }: { url: string | null | undefined }) {
  const m = meetingLink(url);
  if (!m || !url) return null;
  const label = m.known ? t('online.joinKnown', { provider: m.provider }) : t('online.join', { host: m.host });
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-online-join={m.provider}>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
        title={url}
      >
        <Video className="size-4 text-[var(--color-accent-text)]" aria-hidden /> {label}
      </a>
      <button
        type="button"
        onClick={() =>
          void copyText(url).then((ok) => (ok ? toast(t('online.copied')) : toast(t('error.generic'), { kind: 'error' })))
        }
        aria-label={t('online.copy')}
        title={t('online.copy')}
        className="grid size-11 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
        data-online-copy=""
      >
        <Copy className="size-4" aria-hidden />
      </button>
    </span>
  );
}

/** Short for lists: “Microsoft Teams” or “online (page)” – without link, the line remains calm */
export function onlineShort(url: string | null | undefined): string | null {
  const m = meetingLink(url);
  return m ? (m.known ? m.provider : t('online.short', { host: m.host })) : null;
}

/** Place and Online together in one line (“Office · Microsoft Teams”) */
export const placeText = (e: { location: string | null; onlineUrl?: string | null }) => [e.location, onlineShort(e.onlineUrl)].filter(Boolean).join(' · ');
