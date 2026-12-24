import '../../i18n/deLazy.js';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { ExternalAccessDto, ExternalAccessListDto, ExternalLockPreviewDto, ExternalLockResultDto, ExternalState, ExternalType } from '@werft/contracts';
import { formatDate, formatWhen, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Input, Notice, Select } from '../../ui/ui.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';

const KEY = ['external'] as const;
const ShareManager=lazy(()=>import('../share/ExternalShareManager.js'));
const LIVE: ExternalState[] = ['active', 'open', 'locked', 'expired'];

/**
 * Projektinsel W10 „Externe Zugriffe“: alle Gastzugänge, Gast-Einladungen, Freigabelinks und Kalender-Abos, die die
 * angemeldete Person verwalten darf (der Server schneidet zu). Aktive Zugriffe zuerst, Beendetes als Historie
 * abrufbar; einzelner Widerruf und Notfallsperre je Projekt.
 */
export function ExternalAccess({ initialProject = '', initialWorkspace = '' }: { initialProject?: string; initialWorkspace?: string }) {
  const data = useQuery({ queryKey: KEY, queryFn: () => api.get<ExternalAccessListDto>('/api/external-access') });
  const [q, setQ] = useState('');
  const [ws, setWs] = useState(initialWorkspace);
  const [projectId, setProjectId] = useState(initialProject);
  const [type, setType] = useState<'' | ExternalType>('');
  const [state, setState] = useState<'' | ExternalState | 'live'>('live');
  const [expiring, setExpiring] = useState(false);

  const items = useMemo(() => {
    const all = data.data?.items ?? [];
    const needle = q.trim().toLowerCase();
    const soon = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    return all.filter(
      (i) =>
        (!ws || i.workspace.id === ws) &&
        (!projectId || i.project?.id === projectId) &&
        (!type || i.type === type) &&
        (state === '' || (state === 'live' ? LIVE.includes(i.state) : i.state === state)) &&
        (!expiring || (!!i.until && i.until.slice(0, 10) <= soon && LIVE.includes(i.state))) &&
        (!needle || [i.who, i.email ?? '', i.project?.name ?? '', i.scope, i.workspace.name].some((x) => x.toLowerCase().includes(needle))),
    );
  }, [data.data, q, ws, projectId, type, state, expiring]);

  if (data.isPending) return <ViewSkeleton kind="table" />;
  if (data.isError) return <Notice kind="error">{(data.error as Error).message}</Notice>;
  const d = data.data;
  const projects = d.projects.filter((p) => !ws || p.workspaceId === ws);
  const lockable = projectId ? d.projects.find((p) => p.id === projectId) : undefined;

  return (
    <div className="space-y-4" data-external-access="">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('ext.intro')}</p>
      {!d.projects.length ? (
        <Notice>{t('ext.none')}</Notice>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" role="search" aria-label={t('ext.filters')}>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('ext.search')} aria-label={t('ext.search')} />
            {d.workspaces.length > 1 && (
              <Select value={ws} onChange={(e) => (setWs(e.target.value), setProjectId(''))} aria-label={t('ext.workspace')}>
                <option value="">{t('ext.allWorkspaces')}</option>
                {d.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            )}
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={t('ext.project')}>
              <option value="">{t('ext.allProjects')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.lock ? ` – ${t('ext.lockedShort')}` : ''}
                </option>
              ))}
            </Select>
            <Select value={type} onChange={(e) => setType(e.target.value as '' | ExternalType)} aria-label={t('ext.type')}>
              <option value="">{t('ext.allTypes')}</option>
              {(['guest', 'invitation', 'link', 'feed'] as const).map((x) => (
                <option key={x} value={x}>
                  {t(`ext.type.${x}` as MessageKey)}
                </option>
              ))}
            </Select>
            <Select value={state} onChange={(e) => setState(e.target.value as '' | ExternalState | 'live')} aria-label={t('ext.state')}>
              <option value="live">{t('ext.stateLive')}</option>
              <option value="">{t('ext.stateAll')}</option>
              {(['active', 'open', 'locked', 'expired', 'ended', 'revoked'] as const).map((x) => (
                <option key={x} value={x}>
                  {t(`ext.state.${x}` as MessageKey)}
                </option>
              ))}
            </Select>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={expiring} onChange={(e) => setExpiring(e.target.checked)} className="size-4" /> {t('ext.expiringSoon')}
            </label>
          </div>
          {lockable && <LockPanel project={lockable} />}
          <p className="text-sm text-zinc-500" aria-live="polite">
            {t('ext.count', { n: items.length })}
          </p>
          <ul className="space-y-2" aria-label={t('ext.list')}>
            {items.map((i) => (
              <Row key={i.id} item={i} />
            ))}
          </ul>
          <details className="text-sm text-zinc-500">
            <summary className="min-h-11 cursor-pointer py-2">{t('ext.excluded')}</summary>
            <ul className="list-disc space-y-1 pl-4">
              {d.excluded.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}

function Row({ item: i }: { item: ExternalAccessDto }) {
  const [managing,setManaging]=useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = LIVE.includes(i.state);
  const tone = i.state === 'active' || i.state === 'open' ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : i.state === 'locked' ? 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200' : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
  async function revoke() {
    setBusy(true);
    try {
      await api.post('/api/external-access/revoke', { opId: newOpId(), id: i.id });
      toast(t('ext.revoked', { who: i.who }));
      await queryClient.invalidateQueries({ queryKey: KEY });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('ext.failed'), { kind: 'error' });
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  return (
    <li className="rounded-xl border border-zinc-200 bg-white p-3 text-sm dark:border-zinc-800 dark:bg-zinc-900" data-ext-item={i.id} data-ext-state={i.state} data-ext-type={i.type}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="block font-medium break-words">
            {i.who}
            {i.email && i.email !== i.who && <span className="ml-2 font-normal text-zinc-500">{i.email}</span>}
          </span>
          <span className="block text-zinc-600 dark:text-zinc-400">
            {t(`ext.type.${i.type}` as MessageKey)} · {i.project?.name ?? '–'} <span className="text-zinc-500">({i.workspace.name})</span>
          </span>
        </span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{t(`ext.state.${i.state}` as MessageKey)}</span>
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-zinc-600 sm:grid-cols-2 lg:grid-cols-4 dark:text-zinc-400">
        <div>
          <dt className="inline text-zinc-500">{t('ext.scope')}: </dt>
          <dd className="inline">{i.scope}</dd>
        </div>
        <div>
          <dt className="inline text-zinc-500">{t('ext.rights')}: </dt>
          <dd className="inline">{i.access ? t(`guests.access.${i.access}` as MessageKey) : '–'}</dd>
        </div>
        <div>
          <dt className="inline text-zinc-500">{t('ext.until')}: </dt>
          <dd className="inline">{i.until ? formatDate(i.until.length === 10 ? `${i.until}T12:00:00` : i.until) : t('ext.unlimited')}</dd>
        </div>
        <div>
          <dt className="inline text-zinc-500">{t('ext.lastUsed')}: </dt>
          <dd className="inline">{i.lastUsedAt ? formatWhen(i.lastUsedAt) : i.type === 'link' || i.type === 'projectlink' ? t('ext.neverUsed') : t('ext.notRecorded')}</dd>
        </div>
        {(i.createdAt || i.createdBy) && (
          <div className="sm:col-span-2">
            <dt className="inline text-zinc-500">{t('ext.created')}: </dt>
            <dd className="inline">
              {i.createdAt ? formatWhen(i.createdAt) : ''}
              {i.createdBy ? ` · ${i.createdBy}` : ''}
            </dd>
          </div>
        )}
        {i.limits.length > 0 && (
          <div className="sm:col-span-2">
            <dt className="inline text-zinc-500">{t('ext.limits')}: </dt>
            <dd className="inline">{i.limits.join(' · ')}</dd>
          </div>
        )}
      </dl>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {live&&i.type==='link'&&i.targetId&&i.project&&(i.kind==='file'||i.kind==='folder')&&<Button variant="ghost" onClick={()=>setManaging(true)}>{t('material.manage')}</Button>}
        {managing&&<Suspense fallback={<p role="status">{t('common.loading')}</p>}><ShareManager item={i} onClose={()=>{setManaging(false);void queryClient.invalidateQueries({queryKey:KEY});}}/></Suspense>}
        {live &&
          (confirm ? (
            <>
              <span className="text-sm">{t('ext.confirm', { who: i.who })}</span>
              <Button variant="danger" busy={busy} onClick={() => void revoke()}>
                {t('ext.revoke')}
              </Button>
              <Button variant="ghost" onClick={() => setConfirm(false)}>
                {t('common.cancel')}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirm(true)} aria-label={t('ext.revokeNamed', { who: i.who })}>
              {t('ext.revoke')}
            </Button>
          ))}
        {i.project && i.type !== 'feed' && (
          <Link to="/p/$projectId" params={{ projectId: i.project.id }} className="inline-flex min-h-11 items-center px-2 text-sm underline">
            {t('ext.openProject')}
          </Link>
        )}
      </div>
    </li>
  );
}

/** Notfallsperre eines Projekts: Vorschau (Umfang und Anzahl), Grund, Ergebnis; Entsperren */
function LockPanel({ project }: { project: ExternalAccessListDto['projects'][number] }) {
  const preview = useQuery({ queryKey: [...KEY, 'lock', project.id], queryFn: () => api.get<ExternalLockPreviewDto>(`/api/projects/${project.id}/external-lock`) });
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExternalLockResultDto | null>(null);
  async function run(lock: boolean) {
    setBusy(true);
    try {
      const r = lock
        ? await api.post<ExternalLockResultDto>(`/api/projects/${project.id}/external-lock`, { opId: newOpId(), reason })
        : await api.del<ExternalLockResultDto>(`/api/projects/${project.id}/external-lock`, { opId: newOpId() });
      setResult(r);
      setOpen(false);
      setReason('');
      await queryClient.invalidateQueries({ queryKey: KEY });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('ext.failed'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  const p = preview.data;
  return (
    <Card className="space-y-3" data-lock-panel="">
      {project.lock ? (
        <>
          <p className="flex items-start gap-2 font-medium text-red-800 dark:text-red-300">
            <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden /> {t('ext.lockedSince', { when: formatWhen(project.lock.at) })}
          </p>
          <p className="text-sm">
            {t('ext.reason')}: {project.lock.reason}
          </p>
          <p className="text-sm text-zinc-500">{t('ext.unlockHint')}</p>
          <Button busy={busy} onClick={() => void run(false)}>
            {t('ext.unlock')}
          </Button>
        </>
      ) : (
        <>
          <p className="flex items-start gap-2 font-medium">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-700" aria-hidden /> {t('ext.lockTitle', { name: project.name })}
          </p>
          {p && <p className="text-sm" data-lock-preview="">{t('ext.lockPreview', { guests: p.guests, invitations: p.invitations, links: p.links, feeds: p.feeds })}</p>}
          <p className="text-sm text-zinc-500">{t('ext.lockHint')}</p>
          {open ? (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="block text-sm font-medium">{t('ext.reason')}</span>
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={t('ext.reasonHint')} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" busy={busy} disabled={reason.trim().length < 3} onClick={() => void run(true)}>
                  {t('ext.lockNow')}
                </Button>
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="danger" onClick={() => setOpen(true)}>
              {t('ext.lock')}
            </Button>
          )}
        </>
      )}
      {result && (
        <Notice kind={result.complete ? 'success' : 'error'}>
          {result.locked ? t('ext.lockedResult', { guests: result.guests, invitations: result.invitations, links: result.links, feeds: result.feeds }) : t('ext.unlockedResult')}
          {!result.complete && ` ${t('ext.partial', { what: result.failed.join(', ') })}`}
        </Notice>
      )}
    </Card>
  );
}

export default function ExternalAccessPage({ projectId }: { projectId?: string }) {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t('ext.title')}</h1>
      <ExternalAccess initialProject={projectId ?? ''} />
    </div>
  );
}
