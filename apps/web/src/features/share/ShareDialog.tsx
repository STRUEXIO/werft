import { legacyTaskScope, newTaskScope, TaskScopeControls } from './TaskShareScope.js';
import { copyText } from '../../platform/clipboard.js';
import { lazy, Suspense, useState } from 'react';
const MaterialScopeControls = lazy(()=>import('./MaterialShareControls.js'));
const ProjectLinks = lazy(() => import('./ProjectLinks.js').then((m) => ({ default: m.ProjectLinks })));
import { useQuery } from '@tanstack/react-query';
import { Copy, Eye, EyeOff, Globe2, Link2, Lock, Trash2, UserPlus, Users } from 'lucide-react';
import { openPeople } from './shareIntent.js';
import { addDays, type ShareKind } from '@werft/domain';
import type { AudienceDto, AudiencePersonDto, ProjectDto, ShareLinkDto, MaterialShareScope } from '@werft/contracts';
import { formatDue, formatWhen, t, today } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient, useFileVersions, useShares } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';

/**
 * Share by link (P20, ADR 0023). Online action without source basket: If you send a link, you need the address
 * immediately. One active link per content; newly create makes the old one invalid.
 */
export function mayShare(project: ProjectDto): boolean {
  if (project.role === 'guest' || project.sharing === 'off') return false;
  return project.sharing === 'members' || project.role === 'lead';
}

const invalidate = (pid: string) => void queryClient.invalidateQueries({ queryKey: ['shares', pid] });
const failed = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });

export async function copyLink(url: string) {
  if (await copyText(url)) toast(t('share.copied'));
  else window.prompt(t('share.copyManually'), url);
}

const defaultMaterial = ():MaterialShareScope=>({view:true,download:true,upload:false});
export const materialPermissionText=(scope:MaterialShareScope)=>!scope.view?t('material.canDrop'):[t('material.canView'),scope.download?t('material.canDownload'):null,scope.upload?t('material.canUpload'):null].filter(Boolean).join(', ');

function FileVersionMode({ projectId, fileId, value, onChange, disabled = false }: { projectId: string; fileId: string; value: string | null; onChange?: (versionId: string | null) => void; disabled?: boolean }) {
  const versions = useFileVersions(projectId, fileId);
  return <div className="space-y-2" data-file-share-version=""><label htmlFor={`file-share-version-${fileId}`} className="block text-sm font-medium">{t('share.file.version')}</label><Select id={`file-share-version-${fileId}`} value={value ?? ''} disabled={disabled || !onChange || versions.isPending} onChange={event => onChange?.(event.target.value || null)}><option value="">{t('share.file.latest')}</option>{versions.data?.items.map(version => <option key={version.id} value={version.id}>{t('share.file.pinned', { number: version.number })}{version.current ? ` · ${t('share.file.current')}` : ''}</option>)}</Select><p className="text-xs text-zinc-500">{value ? t('share.file.pinnedHint') : t('share.file.latestHint')}</p></div>;
}

export type Expiry = 'never' | '1' | '7' | '30' | 'date';

export function ShareDialog({ open, onClose, project, kind, targetId, title }: { open: boolean; onClose: () => void; project: ProjectDto; kind: ShareKind; targetId: string; title: string }) {
  const shares = useShares(project.id, targetId, open);
  const link = shares.data?.items[0];
  // Audit 0.36 F10: who is allowed to invite people (direction), chooses first what he plans; otherwise there is only the link
  const [intent, setIntent] = useState<'link' | null>(project.role === 'lead' ? null : 'link');
  const [created, setCreated] = useState(false);
  return (
    <Sheet open={open} onClose={onClose} title={t('share.title', { name: title })}>
      {open && <Audience project={project} kind={kind} targetId={targetId} link={link} />}
      {shares.isPending ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : link ? (
        <>
          {created && (
            <Notice kind="success">
              <span data-share-done="">{t('share.created', { what: t(`share.sum.what.${kind}`, { title }), can: (kind==='file'||kind==='folder')?materialPermissionText(link.materialScope??defaultMaterial()):link.edit ? t('share.sum.canEdit') : (kind === 'task' && link.taskScope?.files) ? t('share.sum.canDownload') : t('share.sum.canView') })}</span>
            </Notice>
          )}
          <ActiveLink project={project} link={link} kind={kind} targetId={targetId} />
        </>
      ) : intent === null ? (
        <ShareIntents
          project={project}
          linkLabel={t(`share.intent.link.${kind}`)}
          linkHint={mayShare(project) ? t('share.intent.linkHint') : project.sharing === 'off' ? t('share.off') : t('share.leadsOnly')}
          onLink={mayShare(project) ? () => setIntent('link') : null}
          onPeople={(focus) => {
            onClose();
            openPeople({ projectId: project.id, focus, ...(focus === 'guests' && kind === 'task' ? { guestTask: { id: targetId, title } } : {}) });
          }}
          guestHint={kind === 'task' ? t('share.intent.guestTask') : t('share.intent.guestHint')}
        />
      ) : mayShare(project) ? (
        <NewLink project={project} kind={kind} targetId={targetId} title={title} onBack={project.role === 'lead' ? () => setIntent(null) : undefined} onCreated={() => setCreated(true)} />
      ) : (
        <Notice>{project.sharing === 'off' ? t('share.off') : t('share.leadsOnly')}</Notice>
      )}
    </Sheet>
  );
}

/**
 * Audit 0.36 F10: three intentions with one sentence each, what they mean – person into the project
 * (everything, with account), guest (detail, with account), link (one content, without account).
 */
export function ShareIntents({
  project,
  linkLabel,
  linkHint,
  onLink,
  onPeople,
  guestHint,
  onProjectLink,
}: {
  project: ProjectDto;
  linkLabel: string;
  linkHint: string;
  onLink: (() => void) | null;
  onPeople: (focus: 'members' | 'guests') => void;
  guestHint: string;
  /** N01: whole project by link (only in project sharing, only project management) */
  onProjectLink?: (() => void) | null;
}) {
  const lead = project.role === 'lead';
  const option = (icon: React.ReactNode, label: string, hint: string, run: (() => void) | null) => (
    <li>
      <button
        type="button"
        disabled={!run}
        onClick={() => run?.()}
        className="flex w-full items-start gap-3 rounded-xl border border-zinc-200 p-3 text-left hover:border-[var(--color-accent)] disabled:opacity-60 disabled:hover:border-zinc-200 dark:border-zinc-800"
      >
        <span className="mt-0.5 shrink-0 text-zinc-500">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{label}</span>
          <span className="block text-sm text-zinc-600 dark:text-zinc-300">{hint}</span>
        </span>
      </button>
    </li>
  );
  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('share.intent.question')}</p>
      <ul className="space-y-2" aria-label={t('share.intent.question')}>
        {lead && option(<Users className="size-5" aria-hidden />, t('share.intent.member'), t('share.intent.memberHint'), () => onPeople('members'))}
        {lead && option(<UserPlus className="size-5" aria-hidden />, t('share.intent.guest'), guestHint, () => onPeople('guests'))}
        {lead && onProjectLink !== undefined && option(<Globe2 className="size-5" aria-hidden />, t('share.intent.projectLink'), project.sharing === 'off' ? t('share.off') : t('share.intent.projectLinkHint'), onProjectLink)}
        {option(<Link2 className="size-5" aria-hidden />, linkLabel, linkHint, onLink)}
      </ul>
    </div>
  );
}

/** Audit 0.36 F10: Summary before completion – who, what, what possibilities, how long */
export function ShareSummary({ rows }: { rows: [string, string][] }) {
  return (
    <dl aria-label={t('share.summary')} className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-zinc-100 p-3 text-sm dark:bg-zinc-800">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="font-medium text-zinc-600 dark:text-zinc-300">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ExpiryPicker({ value, date, onChange, onDate }: { value: Expiry; date: string; onChange: (v: Expiry) => void; onDate: (d: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label={t('share.expiry')} value={value} onChange={(e) => onChange(e.target.value as Expiry)}>
        <option value="never">{t('share.expiry.never')}</option>
        <option value="1">{t('share.expiry.1')}</option>
        <option value="7">{t('share.expiry.7')}</option>
        <option value="30">{t('share.expiry.30')}</option>
        <option value="date">{t('share.expiry.date')}</option>
      </Select>
      {value === 'date' && <input type="date" min={today()} aria-label={t('share.expiryDate')} value={date} onChange={(e) => onDate(e.target.value)} className="min-h-11 rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900" />}
    </div>
  );
}

export const expiresOn = (v: Expiry, date: string): string | null => (v === 'never' ? null : v === 'date' ? date || null : addDays(today(), Number(v) - 1));

function NewLink({ project, kind, targetId, title, onBack, onCreated }: { project: ProjectDto; kind: ShareKind; targetId: string; title: string; onBack?: () => void; onCreated?: () => void }) {
  const [expiry, setExpiry] = useState<Expiry>('30');
  const [date, setDate] = useState('');
  const [withPassword, setWithPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [edit, setEdit] = useState(false);
  const [taskScope, setTaskScope] = useState(newTaskScope);
  const [materialScope,setMaterialScope]=useState(defaultMaterial);
  const [fileVersionId, setFileVersionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const r = await api.post<ShareLinkDto>(`/api/projects/${project.id}/shares`, { opId: newOpId(), kind, targetId, expiresOn: expiresOn(expiry, date), password: withPassword ? password : null, edit, ...(kind === 'task' ? { taskScope } : {}), ...((kind==='file'||kind==='folder')?{materialScope}:{}), ...(kind === 'file' ? { fileVersionId } : {}) });
      onCreated?.();
      invalidate(project.id);
      await copyLink(r.url);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-6">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t(`share.intro.${kind}`)}</p>
      <div className="space-y-2">
        <p className="text-sm font-medium">{t('share.expiry')}</p>
        <ExpiryPicker value={expiry} date={date} onChange={setExpiry} onDate={setDate} />
      </div>
      <div className="space-y-2">
        <label className="flex min-h-10 items-center gap-3 text-sm">
          <input type="checkbox" checked={withPassword} onChange={(e) => setWithPassword(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          {t('share.withPassword')}
        </label>
        {withPassword && <Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('share.passwordPlaceholder')} aria-label={t('common.password')} maxLength={200} />}
      </div>
      {(kind==='file'||kind==='folder')&&<Suspense fallback={null}><MaterialScopeControls value={materialScope} folder={kind==='folder'} onChange={setMaterialScope} disabled={busy}/></Suspense>}
      {kind === 'file' && <FileVersionMode projectId={project.id} fileId={targetId} value={fileVersionId} onChange={setFileVersionId} disabled={busy} />}
      {kind === 'task' && <TaskScopeControls projectId={project.id} taskId={targetId} value={taskScope} onChange={setTaskScope} disabled={busy} />}
      {/* P22: Pages only – Co-writing without an account */}
      {kind === 'page' && (
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={edit} onChange={(e) => setEdit(e.target.checked)} className="mt-1 size-4 accent-[var(--color-accent)]" />
          <span>
            <span className="block">{t('share.allowEdit')}</span>
            <span className="block text-xs text-zinc-500">{t('share.allowEditHint')}</span>
          </span>
        </label>
      )}
      <ShareSummary
        rows={[
          [t('share.sum.who'), withPassword ? t('share.sum.whoLinkPassword') : t('share.sum.whoLink')],
          [t('share.sum.what'), t(`share.sum.what.${kind}`, { title })],
          [t('share.sum.can'), (kind==='file'||kind==='folder')?materialPermissionText(materialScope):kind === 'page' && edit ? t('share.sum.canEdit') : (kind === 'task' && taskScope.files) ? t('share.sum.canDownload') : t('share.sum.canView')],
          [t('share.sum.until'), expiry === 'never' ? t('share.sum.untilRevoked') : expiry === 'date' && !date ? '–' : t('share.sum.untilDate', { date: formatDue(expiresOn(expiry, date) ?? today()) })],
        ]}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} disabled={(withPassword && password.length < 4) || (expiry === 'date' && !date)} onClick={() => void create()}>
          <Link2 className="size-4" aria-hidden /> {t('share.create')}
        </Button>
        {onBack && (
          <Button variant="ghost" onClick={onBack}>
            {t('share.intent.back')}
          </Button>
        )}
      </div>
    </div>
  );
}

function ActiveLink({ project, link, kind, targetId }: { project: ProjectDto; link: ShareLinkDto; kind: ShareKind; targetId: string }) {
  const [editing, setEditing] = useState(false);
  const [taskScope, setTaskScope] = useState(link.taskScope ?? legacyTaskScope);
  const [materialScope,setMaterialScope]=useState(link.materialScope??defaultMaterial());
  const [fileVersionId, setFileVersionId] = useState(link.fileVersionId);
  const [confirm, setConfirm] = useState(false);
  const [expiry, setExpiry] = useState<Expiry>('never');
  const [date, setDate] = useState(link.expiresOn ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function patch(p: Record<string, unknown>) {
    setBusy(true);
    try {
      await api.patch(`/api/shares/${link.id}`, { opId: newOpId(), expectedVersion: link.version, patch: p });
      invalidate(project.id);
      setEditing(false);
      setPassword('');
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
  async function renew() {
    try {
      const r = await api.post<ShareLinkDto>(`/api/projects/${project.id}/shares`, { opId: newOpId(), kind, targetId, expiresOn: link.expiresOn && !link.expired ? link.expiresOn : null, password: null, edit: link.edit, ...(kind === 'task' ? { taskScope: link.taskScope ?? legacyTaskScope } : {}), ...((kind==='file'||kind==='folder')?{materialScope:link.materialScope??defaultMaterial()}:{}), ...(kind === 'file' ? { fileVersionId: link.fileVersionId } : {}) });
      invalidate(project.id);
      await copyLink(r.url);
    } catch (err) {
      failed(err);
    }
  }

  return (
    <div className="space-y-6">
      {link.expired && <Notice kind="error">{t('share.expired')}</Notice>}
      <div className="flex gap-2">
        <Input readOnly value={link.url} aria-label={t('share.url')} onFocus={(e) => e.target.select()} className="font-mono text-xs" />
        <Button variant="primary" onClick={() => void copyLink(link.url)}>
          <Copy className="size-4" aria-hidden /> {t('share.copy')}
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-zinc-500">{t('share.by')}</dt>
        <dd>
          {link.createdByName ?? '–'} · {formatWhen(link.createdAt)}
        </dd>
        <dt className="text-zinc-500">{t('share.expiry')}</dt>
        <dd>{link.expiresOn ? t('share.until', { date: formatDue(link.expiresOn) }) : t('share.expiry.never')}</dd>
        <dt className="text-zinc-500">{t('common.password')}</dt>
        <dd className="flex items-center gap-1">{link.hasPassword ? <><Lock className="size-3.5" aria-hidden /> {t('share.passwordSet')}</> : t('share.passwordOff')}</dd>
        {link.kind === 'page' && (
          <>
            <dt className="text-zinc-500">{t('share.mode.label')}</dt>
            <dd>{link.edit ? t('share.editOn') : t('share.editOff')}</dd>
          </>
        )}
        <dt className="text-zinc-500">{t('share.views')}</dt>
        <dd>{link.lastAccessAt ? t('share.viewsLast', { n: link.accessCount, when: formatWhen(link.lastAccessAt) }) : t('share.viewsNone')}</dd>
      </dl>
      {link.log && link.log.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-zinc-600 dark:text-zinc-400">{t('share.log')}</summary>
          <ul className="mt-2 space-y-1">
            {link.log.slice(0, 20).map((x, i) => (
              <li key={i} className="flex gap-3 text-zinc-600 dark:text-zinc-400">
                <span className="w-36 shrink-0">{formatWhen(x.at)}</span>
                <span className={x.result === 'denied' ? 'text-red-700 dark:text-red-400' : ''}>
                  {t(`share.result.${x.result}`)}
                  {x.name ? ` (${x.name})` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {(kind==='file'||kind==='folder')&&!editing&&<Suspense fallback={null}><MaterialScopeControls value={link.materialScope??defaultMaterial()} folder={kind==='folder'}/></Suspense>}
      {kind === 'file' && !editing && <FileVersionMode projectId={project.id} fileId={targetId} value={link.fileVersionId} />}
      {kind === 'task' && !editing && <TaskScopeControls projectId={project.id} taskId={targetId} value={link.taskScope ?? legacyTaskScope} />}
      {link.canManage && !editing && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => { setTaskScope(link.taskScope ?? legacyTaskScope); setMaterialScope(link.materialScope??defaultMaterial()); setFileVersionId(link.fileVersionId); setEditing(true); }}>
            {t(kind==='file'||kind==='folder'?'material.change':kind === 'task' ? 'share.task.change' : 'share.change')}
          </Button>
          <Button variant="ghost" onClick={() => void renew()}>
            {t('share.renew')}
          </Button>
          <Button variant="danger" onClick={() => setConfirm(true)}>
            <Trash2 className="size-4" aria-hidden /> {t('share.revoke')}
          </Button>
        </div>
      )}
      {link.canManage && editing && (
        <div className="space-y-4 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          {(kind==='file'||kind==='folder')&&<Suspense fallback={null}><MaterialScopeControls value={materialScope} folder={kind==='folder'} onChange={setMaterialScope} disabled={busy}/><Button busy={busy} onClick={()=>void patch({materialScope})}>{t('material.saveRights')}</Button></Suspense>}
          {kind === 'file' && <><FileVersionMode projectId={project.id} fileId={targetId} value={fileVersionId} onChange={setFileVersionId} disabled={busy} /><Button busy={busy} onClick={() => void patch({ fileVersionId })}>{t('share.file.saveVersion')}</Button></>}
          {kind === 'task' && <><TaskScopeControls projectId={project.id} taskId={targetId} value={taskScope} onChange={setTaskScope} disabled={busy} /><Button variant="secondary" busy={busy} onClick={() => void patch({ taskScope })}>{t('share.task.saveScope')}</Button></>}
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('share.expiry')}</p>
            <ExpiryPicker value={expiry} date={date} onChange={setExpiry} onDate={setDate} />
            <Button variant="secondary" busy={busy} disabled={expiry === 'date' && !date} onClick={() => void patch({ expiresOn: expiresOn(expiry, date) })}>
              {t('share.saveExpiry')}
            </Button>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('common.password')}</p>
            <div className="flex flex-wrap gap-2">
              <Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('share.passwordPlaceholder')} aria-label={t('share.newPassword')} maxLength={200} className="min-w-40 flex-1" />
              <Button variant="secondary" busy={busy} disabled={password.length < 4} onClick={() => void patch({ password })}>
                {t('share.setPassword')}
              </Button>
              {link.hasPassword && (
                <Button variant="ghost" busy={busy} onClick={() => void patch({ password: null })}>
                  {t('share.removePassword')}
                </Button>
              )}
            </div>
          </div>
          {link.kind === 'page' && (
            <label className="flex items-center gap-3 text-sm">
              <input type="checkbox" checked={link.edit} disabled={busy} onChange={(e) => void patch({ edit: e.target.checked })} className="size-4 accent-[var(--color-accent)]" />
              {t('share.allowEdit')}
            </label>
          )}
          <Button variant="ghost" onClick={() => setEditing(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title={t('share.revokeTitle')} confirm={t('share.revoke')} danger onConfirm={() => void revoke()}>
        <p>{t('share.revokeText')}</p>
      </ConfirmDialog>
    </div>
  );
}

/** Project setting (project management) and all active links of the project – for overview and retraction */
export function ProjectSharing({ project, onMode }: { project: ProjectDto; onMode: (m: ProjectDto['sharing']) => void }) {
  return (
    <DetailSection id="project-sharing" title={t('share.mode')} icon={Link2}>
      <fieldset className="space-y-1">
        <legend className="sr-only">{t('share.mode')}</legend>
        {(['members', 'leads', 'off'] as const).map((m) => (
          <label key={m} className="flex min-h-10 items-center gap-2 text-sm">
            <input type="radio" name="sharing" checked={project.sharing === m} onChange={() => onMode(m)} className="size-4 accent-[var(--color-accent)]" />
            {t(`share.mode.${m}`)}
          </label>
        ))}
        <p className="text-xs text-zinc-500">{t('share.modeHint')}</p>
      </fieldset>
      <ActiveLinks project={project} />
    </DetailSection>
  );
}

/** All active links of the project (project management) – in the settings and under “Share” (Audit 0.36 F10) */
function ActiveLinks({ project }: { project: ProjectDto }) {
  const shares = useShares(project.id, null, project.role === 'lead');
  const items = shares.data?.items ?? [];
  return (
    <>
      {items.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('share.active', { n: items.length })}</p>
          <ul className="space-y-1">
            {items.map((l) => (
              <li key={l.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {t(`share.kind.${l.kind}`)}: {l.title}
                  <span className="text-zinc-500"> · {l.expired ? t('share.expiredShort') : l.expiresOn ? t('share.until', { date: formatDue(l.expiresOn) }) : t('share.expiry.never')}{l.hasPassword ? ` · ${t('share.passwordOn')}` : ''} · {t('share.viewsShort', { n: l.accessCount })}</span>
                </span>
                <Button variant="ghost" className="px-2" aria-label={t('share.copyOf', { name: l.title })} onClick={() => void copyLink(l.url)}>
                  <Copy className="size-4" aria-hidden />
                </Button>
                <Button
                  variant="danger"
                  className="px-2"
                  aria-label={t('share.revokeOf', { name: l.title })}
                  onClick={() =>
                    void api.del(`/api/shares/${l.id}`, { opId: newOpId() }).then(() => {
                      invalidate(project.id);
                      toast(t('share.revoked'));
                    }, failed)
                  }
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Audit 0.36 F10: “Share...” in the project menu – first the intention, then the right place */
export function ShareStart({ project, onClose, onPeople }: { project: ProjectDto; onClose: () => void; onPeople: (focus: 'members' | 'guests') => void }) {
  const [mode, setMode] = useState<'start' | 'links' | 'project'>(project.role !== 'lead' ? 'links' : 'start');
  return (
    <Sheet open onClose={onClose} title={mode === 'project' ? t('share.intent.projectLink') : t('share.intent.title')}>
      {mode === 'project' ? (
        <Suspense fallback={<p className="text-sm text-zinc-500">{t('common.loading')}</p>}>
          <ProjectLinks project={project} onBack={() => setMode('start')} />
        </Suspense>
      ) : mode === 'links' ? (
        <div className="space-y-3">
          <p className="text-sm text-zinc-600 dark:text-zinc-300">{t('share.intent.linkProjectHint')}</p>
          <ActiveLinks project={project} />
          {project.role === 'lead' && (
            <Button variant="ghost" onClick={() => setMode('start')}>
              {t('share.intent.back')}
            </Button>
          )}
        </div>
      ) : (
        <ShareIntents
          project={project}
          linkLabel={t('share.intent.linkProject')}
          linkHint={t('share.intent.linkHint')}
          onLink={() => setMode('links')}
          onPeople={onPeople}
          guestHint={t('share.intent.guestHint')}
          onProjectLink={() => setMode('project')}
        />
      )}
    </Sheet>
  );
}

const LEVEL: Record<NonNullable<AudiencePersonDto['level']>, string> = { edit: 'share.aud.edit', execute: 'share.aud.execute', comment: 'share.aud.comment', view: 'share.aud.view' };

/** Briefing AF26: “This is how... this content” – a sentence from the actual, server-checked point of view */
function howSees(p: AudiencePersonDto): string {
  const can = p.level ? t(LEVEL[p.level] as 'share.aud.view') : '';
  if (p.reason === 'lead') return t('share.how.lead', { name: p.name });
  if (p.reason === 'member') return t('share.how.member', { name: p.name });
  if (p.reason === 'area-hidden') return p.areaName ? t('share.how.areaHidden', { name: p.name, area: p.areaName }) : t('share.how.hidden', { name: p.name });
  if (p.reason === 'guest-task') return t('share.how.guestTask', { name: p.name, can });
  if (p.reason === 'guest-scope') return t('share.how.guestScope', { name: p.name, can });
  return t('share.how.guestOutside', { name: p.name });
}

/**
 * Briefing AF26: Recipient Preview – who actually sees this content (people only for project management) and
 * what a “person with this link” gets.
 */
function Audience({ project, kind, targetId, link }: { project: ProjectDto; kind: ShareKind; targetId: string; link?: ShareLinkDto }) {
  const q = useQuery({ queryKey: ['shares', project.id, 'audience', targetId], queryFn: () => api.get<AudienceDto>(`/api/projects/${project.id}/audience?kind=${kind}&id=${targetId}`) });
  const [open, setOpen] = useState<string | null>(null);
  const d = q.data;
  if (!d) return null;
  const linkCan = link ? t('share.aud.linkCan', { can: (kind==='file'||kind==='folder')?materialPermissionText(link.materialScope??defaultMaterial()):link.edit ? t('share.sum.canEdit') : (kind === 'task' && link.taskScope?.files) ? t('share.sum.canDownload') : t('share.sum.canView') }) : null;
  return (
    <section aria-label={t('share.aud.title')} className="mb-6 space-y-2" data-audience="">
      <h3 className="text-sm font-semibold">{t('share.aud.title')}</h3>
      <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
        {d.people?.map((p) => (
          <li key={p.userId} data-person={p.name}>
            <button type="button" aria-expanded={open === p.userId} onClick={() => setOpen(open === p.userId ? null : p.userId)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900">
              {p.level ? <Eye className="size-4 shrink-0 text-emerald-700" aria-hidden /> : <EyeOff className="size-4 shrink-0 text-zinc-400" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">
                {p.name}
                <span className="text-zinc-500"> · {t(`share.aud.role.${p.role}` as 'share.aud.role.lead')}</span>
              </span>
              <span className={p.level ? 'shrink-0' : 'shrink-0 text-zinc-500'}>{p.level ? t(LEVEL[p.level] as 'share.aud.view') : t('share.aud.none')}</span>
            </button>
            {open === p.userId && (
              <p className="px-3 pb-2 text-xs text-zinc-600 dark:text-zinc-300" data-how="">
                <span className="font-medium">{t('share.aud.howTitle', { name: p.name })}</span> {howSees(p)}
              </p>
            )}
          </li>
        ))}
        <li className="flex items-start gap-2 px-3 py-2" data-person="link">
          <Link2 className="mt-0.5 size-4 shrink-0 text-zinc-500" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block">{t('share.aud.linkPerson')}</span>
            <span className="block text-xs text-zinc-500">
              {!d.linkable
                ? t('share.aud.linkBlocked')
                : link
                  ? `${linkCan}${link.expiresOn ? ` · ${t('share.until', { date: formatDue(link.expiresOn) })}` : ''} · ${t('share.aud.noIdentity')}`
                  : d.sharing === 'off'
                    ? t('share.off')
                    : t('share.aud.noLink')}
            </span>
          </span>
        </li>
      </ul>
      <p className="text-xs text-zinc-500">{d.people ? t('share.aud.readOnly') : t('share.aud.leadsSeePeople')}</p>
    </section>
  );
}
