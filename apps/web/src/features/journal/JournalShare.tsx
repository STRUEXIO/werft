import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Eye, EyeOff, Link2, Lock, Plus, Trash2 } from 'lucide-react';
import { JOURNAL_KINDS } from '@werft/contracts';
import type { AreaDto, JournalKind, JournalShareScope, ProjectDto, PublicJournalPage, PublicShareDto, ShareLinkDto } from '@werft/contracts';
import { formatDue, formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { copyLink, expiresOn, ExpiryPicker, ShareSummary, type Expiry } from '../share/ShareDialog.js';
import { journalPeriod, SharedJournal, type JournalFilters } from '../share/SharedJournal.js';

/**
 * ADR 0214: Projektjournal per Link teilen. Mehrere Links je Projekt, jeder mit eigener Bezeichnung und eigenem
 * Umfang – ganzes Projekt oder ein Bereich samt Unterbereichen. Online-Aktion ohne Ausgangskorb (ADR 0023).
 */
const newScope = (): JournalShareScope => ({ kinds: [], from: null, until: null, people: false, attachments: true, links: false, areas: true, view: 'visual' });
const kindLabel = (k: JournalKind) => t(`journal.kind.${k}` as MessageKey);
const failed = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
const invalidate = (pid: string) => void queryClient.invalidateQueries({ queryKey: ['shares', pid] });

export function scopeText(s: JournalShareScope): string {
  const parts = [s.kinds.length && s.kinds.length < JOURNAL_KINDS.length ? s.kinds.map(kindLabel).join(', ') : t('jshare.scope.all')];
  const period = journalPeriod(s.from, s.until);
  if (period) parts.push(period);
  for (const f of ['people', 'attachments', 'links', 'areas'] as const) if (s[f]) parts.push(t(`jshare.field.${f}`));
  return parts.join(' · ');
}

export function JournalShare({ project, areas, onClose }: { project: ProjectDto; areas: AreaDto[]; onClose: () => void }) {
  const links = useQuery({
    queryKey: ['shares', project.id, 'journal'] as const, staleTime: 0, refetchOnMount: 'always',
    queryFn: () => api.get<{ items: ShareLinkDto[] }>(`/api/projects/${project.id}/shares?kind=journal`),
  });
  const items = links.data?.items ?? [];
  const [creating, setCreating] = useState(false);
  return (
    <Sheet open wide onClose={onClose} title={t('jshare.title')}>
      <div className="space-y-6" data-journal-share="">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('share.intro.journal')}</p>
        {creating ? <NewJournalLink project={project} areas={areas} onDone={() => setCreating(false)} /> : <Button variant="primary" onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden />{t('jshare.new')}</Button>}
        <section className="space-y-3" aria-label={t('jshare.links')}>
          <h2 className="text-sm font-semibold">{t('jshare.links')}{items.length ? ` (${items.length})` : ''}</h2>
          {links.isPending ? <p className="text-sm text-zinc-500">{t('common.loading')}</p> : !items.length ? <p className="text-sm text-zinc-500">{t('jshare.none')}</p> : (
            <ul className="space-y-3">{items.map((l) => <li key={l.id}><JournalLink project={project} areas={areas} link={l} /></li>)}</ul>
          )}
        </section>
      </div>
    </Sheet>
  );
}

/** Ziel, Arten, Zeitraum und zusätzliche Angaben – für neue Links und zum Ändern */
function ScopeControls({ value, onChange, disabled }: { value: JournalShareScope; onChange: (s: JournalShareScope) => void; disabled?: boolean }) {
  const set = (patch: Partial<JournalShareScope>) => onChange({ ...value, ...patch });
  const all = !value.kinds.length;
  const toggleKind = (k: JournalKind, on: boolean) => {
    const base = all ? [...JOURNAL_KINDS] : value.kinds;
    const next = on ? [...new Set([...base, k])] : base.filter((x) => x !== k);
    set({ kinds: next.length === JOURNAL_KINDS.length ? [] : next });
  };
  return (
    <fieldset className="space-y-4" disabled={disabled}>
      <div className="space-y-2">
        <p className="text-sm font-medium">{t('jshare.kinds')}</p>
        <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={all} onChange={(e) => set({ kinds: e.target.checked ? [] : ['decision'] })} />{t('jshare.kindsAll')}</label>
        {!all && (
          <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3">
            {JOURNAL_KINDS.map((k) => <label key={k} className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={value.kinds.includes(k)} onChange={(e) => toggleKind(k, e.target.checked)} />{kindLabel(k)}</label>)}
          </div>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{t('jshare.period')}</p>
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2 text-sm">{t('journal.from')}<Input type="date" value={value.from ?? ''} max={value.until ?? undefined} onChange={(e) => set({ from: e.target.value || null })} /></label>
          <label className="flex items-center gap-2 text-sm">{t('journal.until')}<Input type="date" value={value.until ?? ''} min={value.from ?? undefined} onChange={(e) => set({ until: e.target.value || null })} /></label>
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium">{t('jshare.fields')}</p>
        {(['attachments', 'areas', 'links', 'people'] as const).map((f) => (
          <label key={f} className="flex items-start gap-3 py-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-accent)]" checked={value[f]} onChange={(e) => set({ [f]: e.target.checked })} />
            <span><span className="block">{t(`jshare.field.${f}`)}</span>{f === 'people' && <span className="block text-xs text-zinc-500">{t('jshare.field.peopleHint')}</span>}</span>
          </label>
        ))}
        <p className="pt-1 text-xs text-zinc-500">{t('jshare.always')}</p>
      </div>
      <Field label={t('jshare.view')} hint={t('jshare.viewHint')}>
        <Select value={value.view} onChange={(e) => set({ view: e.target.value as JournalShareScope['view'] })}>
          <option value="visual">{t('sjournal.view.visual')}</option>
          <option value="simple">{t('sjournal.view.simple')}</option>
        </Select>
      </Field>
    </fieldset>
  );
}

/** Empfängervorschau: dieselbe Ansicht wie über den Link, ohne Link und ohne Abruf */
function Preview({ project, targetId, scope }: { project: ProjectDto; targetId: string; scope: JournalShareScope }) {
  const post = (f: JournalFilters, after?: string) => api.post<{ share: PublicShareDto; page: PublicJournalPage }>(`/api/projects/${project.id}/shares/journal-preview?${new URLSearchParams({ ...f, ...(after ? { after } : {}) })}`, { targetId, journalScope: scope });
  const key = JSON.stringify([targetId, scope]);
  const first = useQuery({ queryKey: ['shares', project.id, 'journal-preview', key], queryFn: () => post({}), staleTime: 0 });
  if (first.isError) return <Notice kind="error">{first.error instanceof ApiError ? first.error.message : t('error.generic')}</Notice>;
  if (!first.data?.share.journal) return <p className="text-sm text-zinc-500">{t('common.loading')}</p>;
  return (
    <div className="rounded-2xl bg-zinc-50 p-3 dark:bg-zinc-950" data-journal-preview="">
      <SharedJournal key={key} preview info={first.data.share.journal} load={async (f, after) => (await post(f, after)).page} />
    </div>
  );
}

function NewJournalLink({ project, areas, onDone }: { project: ProjectDto; areas: AreaDto[]; onDone: () => void }) {
  const shareable = areas.filter((a) => a.visibility === 'project');
  const [targetId, setTarget] = useState(project.id);
  const [label, setLabel] = useState('');
  const [scope, setScope] = useState(newScope);
  const [expiry, setExpiry] = useState<Expiry>('30'), [date, setDate] = useState('');
  const [withPassword, setWithPassword] = useState(false), [password, setPassword] = useState('');
  const [preview, setPreview] = useState(false), [busy, setBusy] = useState(false);
  const targetName = targetId === project.id ? t('jshare.target.project') : t('jshare.target.area', { name: areas.find((a) => a.id === targetId)?.name ?? '' });
  async function create() {
    setBusy(true);
    try {
      const r = await api.post<ShareLinkDto>(`/api/projects/${project.id}/shares`, { opId: newOpId(), kind: 'journal', targetId, label: label.trim() || null, journalScope: scope, expiresOn: expiresOn(expiry, date), password: withPassword ? password : null });
      invalidate(project.id);
      onDone();
      await copyLink(r.url);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-6 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-700" data-journal-share-new="">
      <h2 className="text-base font-semibold">{t('jshare.new')}</h2>
      <Field label={t('jshare.label')} hint={t('jshare.labelHint')}><Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} /></Field>
      <Field label={t('jshare.target')} hint={t('jshare.targetHint')}>
        <Select className="w-full" value={targetId} onChange={(e) => setTarget(e.target.value)}>
          <option value={project.id}>{t('jshare.target.project')}</option>
          {shareable.map((a) => <option key={a.id} value={a.id}>{t('jshare.target.area', { name: a.name })}</option>)}
        </Select>
      </Field>
      <ScopeControls value={scope} onChange={setScope} disabled={busy} />
      <div className="space-y-2">
        <p className="text-sm font-medium">{t('share.expiry')}</p>
        <ExpiryPicker value={expiry} date={date} onChange={setExpiry} onDate={setDate} />
      </div>
      <div className="space-y-2">
        <label className="flex min-h-10 items-center gap-3 text-sm"><input type="checkbox" checked={withPassword} onChange={(e) => setWithPassword(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />{t('share.withPassword')}</label>
        {withPassword && <Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('share.passwordPlaceholder')} aria-label={t('common.password')} maxLength={200} />}
      </div>
      <ShareSummary rows={[
        [t('share.sum.who'), withPassword ? t('share.sum.whoLinkPassword') : t('share.sum.whoLink')],
        [t('share.sum.what'), `${targetName} · ${scopeText(scope)}`],
        [t('share.sum.can'), scope.attachments ? t('share.sum.canDownload') : t('share.sum.canView')],
        [t('share.sum.until'), expiry === 'never' ? t('share.sum.untilRevoked') : expiry === 'date' && !date ? '–' : t('share.sum.untilDate', { date: formatDue(expiresOn(expiry, date) ?? '') })],
      ]} />
      <Button variant="ghost" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}{preview ? t('jshare.previewHide') : t('jshare.preview')}</Button>
      {preview && <Preview project={project} targetId={targetId} scope={scope} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} disabled={(withPassword && password.length < 4) || (expiry === 'date' && !date)} onClick={() => void create()}><Link2 className="size-4" aria-hidden />{t('share.create')}</Button>
        <Button variant="ghost" onClick={onDone}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}

function JournalLink({ project, areas, link }: { project: ProjectDto; areas: AreaDto[]; link: ShareLinkDto }) {
  const scope: JournalShareScope = { ...newScope(), ...link.journalScope };
  const [mode, setMode] = useState<'view' | 'scope' | 'settings'>('view');
  const [draft, setDraft] = useState(scope), [label, setLabel] = useState(link.label ?? '');
  const [expiry, setExpiry] = useState<Expiry>('never'), [date, setDate] = useState(link.expiresOn ?? ''), [password, setPassword] = useState('');
  const [preview, setPreview] = useState(false), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false);
  async function patch(p: Record<string, unknown>) {
    setBusy(true);
    try {
      await api.patch(`/api/shares/${link.id}`, { opId: newOpId(), expectedVersion: link.version, patch: p });
      invalidate(project.id);
      setMode('view'); setPassword('');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'version_conflict') invalidate(project.id);
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  async function revoke() {
    try {
      await api.del(`/api/shares/${link.id}`, { opId: newOpId() });
      invalidate(project.id);
      toast(t('share.revoked'));
    } catch (err) {
      failed(err);
    }
  }
  return (
    <article className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900" data-journal-link={link.id}>
      <div className="min-w-0">
        <h3 className="break-words font-semibold">{link.label || t('jshare.untitled')}</h3>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{link.targetId === project.id ? t('jshare.target.project') : t('jshare.target.area', { name: areas.find((a) => a.id === link.targetId)?.name ?? link.title })} · {scopeText(scope)}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
          {link.expired ? <span className="text-red-700 dark:text-red-400">{t('share.expiredShort')}</span> : link.expiresOn ? t('share.until', { date: formatDue(link.expiresOn) }) : t('share.expiry.never')}
          {link.hasPassword && <span className="inline-flex items-center gap-1"><Lock className="size-3" aria-hidden />{t('share.passwordOn')}</span>}
          <span>{t('share.views')}: {link.lastAccessAt ? t('share.viewsLast', { n: link.accessCount, when: formatWhen(link.lastAccessAt) }) : t('share.viewsNone')}</span>
          <span>{t('share.by')}: {link.createdByName ?? '–'} · {formatWhen(link.createdAt)}</span>
        </p>
      </div>
      <div className="flex gap-2">
        <Input readOnly value={link.url} aria-label={t('share.url')} onFocus={(e) => e.target.select()} className="font-mono text-xs" />
        <Button variant="primary" onClick={() => void copyLink(link.url)}><Copy className="size-4" aria-hidden />{t('share.copy')}</Button>
      </div>
      {mode === 'view' && (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}{preview ? t('jshare.previewHide') : t('jshare.preview')}</Button>
          {link.canManage && <>
            <Button variant="secondary" onClick={() => { setDraft(scope); setLabel(link.label ?? ''); setMode('scope'); }}>{t('jshare.change')}</Button>
            <Button variant="ghost" onClick={() => setMode('settings')}>{t('jshare.settings')}</Button>
            <Button variant="danger" onClick={() => setConfirm(true)}><Trash2 className="size-4" aria-hidden />{t('share.revoke')}</Button>
          </>}
        </div>
      )}
      {mode === 'view' && preview && <Preview project={project} targetId={link.targetId} scope={scope} />}
      {mode === 'scope' && (
        <div className="space-y-4 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <Field label={t('jshare.label')}><Input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} /></Field>
          <ScopeControls value={draft} onChange={setDraft} disabled={busy} />
          <Preview project={project} targetId={link.targetId} scope={draft} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" busy={busy} onClick={() => void patch({ journalScope: draft, label: label.trim() || null })}>{t('jshare.saveScope')}</Button>
            <Button variant="ghost" onClick={() => setMode('view')}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}
      {mode === 'settings' && (
        <div className="space-y-4 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('share.expiry')}</p>
            <ExpiryPicker value={expiry} date={date} onChange={setExpiry} onDate={setDate} />
            <Button variant="secondary" busy={busy} disabled={expiry === 'date' && !date} onClick={() => void patch({ expiresOn: expiresOn(expiry, date) })}>{t('share.saveExpiry')}</Button>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('common.password')}</p>
            <div className="flex flex-wrap gap-2">
              <Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('share.passwordPlaceholder')} aria-label={t('share.newPassword')} maxLength={200} className="min-w-40 flex-1" />
              <Button variant="secondary" busy={busy} disabled={password.length < 4} onClick={() => void patch({ password })}>{t('share.setPassword')}</Button>
              {link.hasPassword && <Button variant="ghost" busy={busy} onClick={() => void patch({ password: null })}>{t('share.removePassword')}</Button>}
            </div>
          </div>
          <Button variant="ghost" onClick={() => setMode('view')}>{t('common.cancel')}</Button>
        </div>
      )}
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title={t('share.revokeTitle')} confirm={t('share.revoke')} danger onConfirm={() => void revoke()}>
        <p>{t('share.revokeText')}</p>
      </ConfirmDialog>
    </article>
  );
}
