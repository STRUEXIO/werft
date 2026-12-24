import { GuestFrame } from '../../ui/GuestFrame.js';
import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import type { FormReceiptDto, PublicStatusDto } from '@werft/contracts';
import { formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newUuid } from '../../platform/api.js';
import { Button, Notice } from '../../ui/ui.js';
import { copyText } from '../../platform/clipboard.js';

/**
 * Status page and confirmation of form submission (ADR 0099) – without registration, own close access (never
 * the project link). Shows only the status, the own details and answers of the team; supplement depends on the
 * same process.
 */
const statusUrl = (token: string) => `${location.origin}/stand/${token}`;

/** After sending: receipt and status link – or reference to the confirmation mail */
export function ReceiptPanel({ done }: { done: FormReceiptDto }) {
  const [copied, setCopied] = useState(false);
  if (done.pending)
    return (
      <div className="space-y-3 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800" data-form-pending="">
        <h1 className="text-xl font-semibold">{t('pform.pendingTitle')}</h1>
        <p>{t('pform.pendingText')}</p>
        <p className="text-xs text-zinc-500">{t('pform.pendingHint')}</p>
      </div>
    );
  return (
    <div className="space-y-3 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800" data-form-receipt="">
      <h1 className="text-xl font-semibold">{t('pform.thanks')}</h1>
      {done.waitlist !== undefined && <p className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-form-waitlist={done.waitlist}>{t('pform.waitlistDone', { n: done.waitlist })}</p>}
      {done.confirm && <p>{done.confirm}</p>}
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {t('pform.receipt')} <span className="font-mono">{done.receipt}</span>
      </p>
      {done.status && (
        <div className="space-y-2 rounded-xl bg-zinc-100 p-3 text-sm dark:bg-zinc-900" data-status-link="">
          <p>{t('pform.statusText')}</p>
          <div className="flex flex-wrap gap-2">
            <a href={`/stand/${done.status}`} className="inline-flex min-h-11 items-center rounded-lg border border-zinc-300 bg-white px-3 font-medium dark:border-zinc-700 dark:bg-zinc-950">
              {t('pform.statusOpen')}
            </a>
            <Button
              type="button"
              onClick={() =>
                void copyText(statusUrl(done.status!)).then(setCopied)
              }
            >
              {copied ? t('pform.statusCopied') : t('pform.statusCopy')}
            </Button>
          </div>
        </div>
      )}
      <p className="text-xs text-zinc-500">{t(done.status ? 'pform.receiptHintStatus' : 'pform.receiptHint')}</p>
    </div>
  );
}

/** confirmation link from the mail: first one click confirmed (mail scanner open links, but do not click) */
export function ConfirmSubmission({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<FormReceiptDto | null>(null);
  useEffect(() => {
    document.title = t('pform.confirmTitle');
  }, []);
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      setDone(await api.post<FormReceiptDto>(`/api/f/confirm/${token}`, {}));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('pform.failed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <GuestFrame brand={done?.brand} width="max-w-xl"><div data-form-confirm="">
      {done ? (
        <ReceiptPanel done={done} />
      ) : (
        <div className="space-y-4 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800">
          <h1 className="text-xl font-semibold">{t('pform.confirmTitle')}</h1>
          <p>{t('pform.confirmText')}</p>
          {error && <Notice kind="error">{error}</Notice>}
          <Button variant="primary" busy={busy} onClick={() => void confirm()}>
            {t('pform.confirmButton')}
          </Button>
        </div>
      )}
    </div></GuestFrame>
  );
}

const STATE_TONE: Record<PublicStatusDto['state'], string> = {
  received: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200',
  clarify: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  working: 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200',
  closed: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
};

export default function PublicStatus({ token }: { token: string }) {
  const [data, setData] = useState<PublicStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [msgId, setMsgId] = useState(newUuid);
  useEffect(() => {
    document.title = t('pstatus.docTitle');
    api.get<PublicStatusDto>(`/api/status/${token}`).then(
      (d) => setData(d),
      (e) => setError(e instanceof ApiError && e.status === 410 ? e.message : t('pstatus.unknown')),
    );
  }, [token]);
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setSendError(null);
    try {
      setData(await api.post<PublicStatusDto>(`/api/status/${token}`, { id: msgId, body: text.trim() }));
      setText('');
      setMsgId(newUuid());
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : t('pform.failed'));
    } finally {
      setBusy(false);
    }
  }
  if (!data) return <GuestFrame width="max-w-xl">{error ? <Notice kind="error">{error}</Notice> : <p className="text-sm text-zinc-500">{t('common.loading')}</p>}</GuestFrame>;
  return (
    <GuestFrame brand={data.brand} title={data.instanceName} width="max-w-xl"><div className="space-y-6" data-public-status="">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{data.title}</h1>
        {data.subject !== data.title && <p className="text-zinc-700 dark:text-zinc-300">{data.subject}</p>}
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded-full px-3 py-0.5 font-medium ${STATE_TONE[data.state]}`} data-public-state={data.state}>
            {t(`pstatus.state.${data.state}` as MessageKey)}
          </span>
          {data.waitlisted && <span className="rounded-full bg-amber-100 px-3 py-0.5 font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200" data-public-waitlist="">{t('pstatus.waitlist')}</span>}
          <span className="text-zinc-500">
            {t('pform.receipt')} <span className="font-mono">{data.receipt}</span> · {formatWhen(data.receivedAt)}
          </span>
        </p>
      </header>
      <ol className="space-y-3" aria-label={t('pstatus.history')}>
        {data.messages.map((m) => (
          <li key={m.id} className={`rounded-xl p-3 ${m.from === 'team' ? 'border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/[0.06]' : 'bg-zinc-100 dark:bg-zinc-900'}`} data-status-message={m.from}>
            <p className="mb-1 text-xs font-medium text-zinc-500">
              {t(m.from === 'team' ? 'pstatus.fromTeam' : 'pstatus.fromYou')} · {formatWhen(m.at)}
            </p>
            <p className="text-sm whitespace-pre-wrap">{m.body}</p>
          </li>
        ))}
      </ol>
      {data.canAdd ? (
        <form onSubmit={add} className="space-y-2">
          <label htmlFor="status-add" className="block text-sm font-medium">
            {t('pstatus.addLabel')}
          </label>
          <textarea id="status-add" rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={10_000} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base dark:border-zinc-700 dark:bg-zinc-900" />
          {sendError && <Notice kind="error">{sendError}</Notice>}
          <Button type="submit" variant="primary" busy={busy} disabled={!text.trim()}>
            {t('pstatus.addSend')}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-zinc-500">{t('pstatus.closedHint')}</p>
      )}
      <p className="text-xs text-zinc-500">{t('pstatus.privacy')}</p>
    </div></GuestFrame>
  );
}
