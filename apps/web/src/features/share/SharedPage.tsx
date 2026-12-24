import { SharedTask } from './SharedTask.js';
import { SharedJournal, type JournalFilters } from './SharedJournal.js';
import '../../i18n/deLazy.js';
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { Diamond, Download, FileText, Lock, Pencil } from 'lucide-react';
import { NameForm } from './NameForm.js';
import { MediaHtml } from '../files/MediaHtml.js';

// Audit F13: Editor (Tiptap, Yjs) nur laden, wenn jemand über den Link mitschreibt
const LinkEditor = lazy(() => import('./LinkEditor.js').then((m) => ({ default: m.LinkEditor })));
const SharedMaterial = lazy(()=>import('./SharedMaterial.js'));
const SharedRunSheet = lazy(() => import('./SharedRunSheet.js'));
const SharedPlan = lazy(() => import('./SharedPlan.js'));
import type { PublicShareDto } from '@werft/contracts';
import { formatWhen, t, locale } from '../../i18n/index.js';
import { Button, Card, Field, Input, Notice } from '../../ui/ui.js';
import { GuestFrame } from '../../ui/GuestFrame.js';

/**
 * Öffentliche Ansicht eines Freigabelinks (P20, ADR 0023): ohne Anmeldung, ohne Live-Abgleich, nur lesen. Der Ausweis
 * nach einem Passwort liegt nur in diesem Tab (sessionStorage) und läuft nach 12 Stunden ab.
 */
type State = { kind: 'loading' } | { kind: 'gone' } | { kind: 'locked'; error?: string } | { kind: 'ok'; data: PublicShareDto } | { kind: 'error' };

const passKey = (token: string) => `werft.share.${token.slice(0, 12)}`;
const readPass = (token: string) => {
  try {
    return sessionStorage.getItem(passKey(token)) ?? '';
  } catch {
    return '';
  }
};

export function SharedPage({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [editEnded, setEditEnded] = useState(false);

  async function load(pass = readPass(token)) {
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(token)}`, { headers: pass ? { 'x-share-pass': pass } : {} });
      if (res.status === 401) return setState({ kind: 'locked' });
      if (!res.ok) return setState({ kind: res.status === 404 ? 'gone' : 'error' });
      setState({ kind: 'ok', data: (await res.json()) as PublicShareDto });
    } catch {
      setState({ kind: 'error' });
    }
  }

  useEffect(() => {
    // Suchmaschinen fernhalten, auch wenn der Link irgendwo öffentlich landet
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    void load();
    return () => meta.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (state.kind === 'ok') document.title = `${state.data.title} – ${t('share.publicBy')}`;
  }, [state]);

  async function unlock(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(token)}/unlock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
      if (res.ok) {
        const { pass } = (await res.json()) as { pass: string };
        try {
          sessionStorage.setItem(passKey(token), pass);
        } catch {
          /* ohne Speicher: gilt nur für diesen Aufruf */
        }
        await load(pass);
      } else if (res.status === 404) setState({ kind: 'gone' });
      else setState({ kind: 'locked', error: res.status === 429 ? t('share.tooMany') : t('share.wrongPassword') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <GuestFrame brand={state.kind === 'ok' ? state.data.brand : undefined} title={state.kind === 'ok' ? state.data.project : null}>
        {state.kind === 'loading' && <p className="text-sm text-zinc-500">{t('common.loading')}</p>}
        {state.kind === 'gone' && (
          <Card>
            <h1 className="text-lg font-semibold">{t('share.goneTitle')}</h1>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('share.goneText')}</p>
          </Card>
        )}
        {state.kind === 'error' && <Notice kind="error">{t('error.generic')}</Notice>}
        {state.kind === 'locked' && (
          <Card className="mx-auto max-w-md">
            <form onSubmit={unlock} className="space-y-4">
              <h1 className="flex items-center gap-2 text-lg font-semibold">
                <Lock className="size-5" aria-hidden /> {t('share.lockedTitle')}
              </h1>
              <Field label={t('common.password')} error={state.error}>
                <Input type="password" autoFocus autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Button type="submit" variant="primary" busy={busy} disabled={!password}>
                {t('share.unlock')}
              </Button>
            </form>
          </Card>
        )}
        {state.kind === 'ok' && <Shared data={state.data} token={token} onRefresh={()=>void load()} onEnded={() => setEditEnded(true)} />}
        <p className="mt-8 text-center text-xs text-zinc-400">{state.kind==='ok'&&state.data.material?t('material.footer'):state.kind === 'ok' && state.data.page?.edit && !editEnded ? t('share.footerEdit') : t('share.footer')}</p>
    </GuestFrame>
  );
}

/** ADR 0214: Seite des geteilten Projektjournals – gleicher Passwort-Ausweis wie die Ansicht */
async function journalPage(token: string, f: JournalFilters, after?: string) {
  const pass = readPass(token);
  const res = await fetch(`/api/s/${encodeURIComponent(token)}/journal?${new URLSearchParams({ ...f, ...(after ? { after } : {}) })}`, { headers: pass ? { 'x-share-pass': pass } : {} });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as import('@werft/contracts').PublicJournalPage;
}

function Shared({ data, token, onEnded, onRefresh }: { data: PublicShareDto; token: string; onEnded: () => void; onRefresh: () => void }) {
  // P22: Mitschreiben – erst Name, dann Editor; vorher (und für alle, die nur lesen wollen) die Lesefassung
  const [mode, setMode] = useState<'read' | 'name' | 'edit'>('read');
  const [name, setName] = useState('');
  return (
    <article className="space-y-6">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-semibold break-words">
          {data.task?.milestone && <Diamond className="size-5 shrink-0 fill-[var(--color-accent)] text-[var(--color-accent-text)]" aria-label={t('milestone.mark')} role="img" />}
          {data.title}
        </h1>
        {data.page && <p className="mt-1 text-xs text-zinc-500">{t('share.updated', { when: formatWhen(data.page.updatedAt) })}</p>}
      </header>
      {data.page?.edit && mode === 'read' && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-zinc-300 p-3 text-sm dark:border-zinc-700">
          <span className="min-w-0 flex-1">{t('share.mayEdit')}</span>
          <Button variant="primary" onClick={() => setMode('name')}>
            <Pencil className="size-4" aria-hidden /> {t('share.edit')}
          </Button>
        </div>
      )}
      {data.page && mode === 'name' && (
        <Card>
          <NameForm onName={(n) => (setName(n), setMode('edit'))} />
        </Card>
      )}
      {data.page && mode === 'edit' && (
        <Suspense fallback={<p className="text-sm text-zinc-500">{t('common.loading')}</p>}>
          <LinkEditor token={token} pass={readPass(token)} pageId={data.page.pageId} name={name} onRename={() => setMode('name')} onEnded={onEnded} />
        </Suspense>
      )}
      {data.page && mode !== 'edit' && (
        // HTML erzeugt der Server aus dem Dokumentschema (keine Rohdaten von außen); Bilder laufen über den Link
        <MediaHtml className="werft-doc rounded-2xl bg-white p-4 shadow-sm dark:bg-zinc-900" html={data.page.html} />
      )}
      {data.task && <SharedTask task={data.task} />}
      {data.runsheet && (
        <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
          <SharedRunSheet info={data.runsheet} token={token} />
        </Suspense>
      )}
      {data.plan && (
        <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
          <SharedPlan info={data.plan} />
        </Suspense>
      )}
      {data.journal && <SharedJournal info={data.journal} load={(f: JournalFilters, after?: string) => journalPage(token, f, after)} />}
      {data.material && <Suspense fallback={<p role="status">{t('common.loading')}</p>}><SharedMaterial key={JSON.stringify(data.material.scope)} token={token} pass={readPass(token)} info={data.material} onRefresh={onRefresh}/></Suspense>}
      {data.file && !data.material && (
        <Card>
          {data.file.previewUrl && <img src={data.file.previewUrl} alt={data.title} className="mb-4 max-h-[60vh] w-full rounded-lg object-contain" />}
          <div className="flex flex-wrap items-center gap-3">
            <FileText className="size-5 text-zinc-400" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-sm">
              {data.title} · {(data.file.size / 1024).toLocaleString(locale, { maximumFractionDigits: 0 })} KB
            </span>
            <a href={data.file.downloadUrl} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-on-accent hover:bg-accent-hover">
              <Download className="size-4" aria-hidden /> {t('share.download')}
            </a>
          </div>
        </Card>
      )}
    </article>
  );
}
