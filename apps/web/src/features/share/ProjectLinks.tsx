import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Eye, Globe2, Trash2 } from 'lucide-react';
import { addDays, type GuestAccess } from '@werft/domain';
import type { ProjectDto, ProjectLinkDto } from '@werft/contracts';
import { formatDue, formatWhen, t, today } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient, useProjectSnapshot } from '../../platform/queries.js';
import { plannedPreviewId } from '../../platform/preview.js';
import { toast } from '../../platform/toast.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { copyLink, ShareSummary } from './ShareDialog.js';
import { AreaChoice, toolChoices, toolsPreview, toolsText, ToolPicker, type ToolChoice } from './GuestTools.js';
import type { AreaDto } from '@werft/contracts';

/**
 * Abnahme 0.58 N01 (ADR 0055): „Projekt per Link teilen“ – Stufe, Bezeichnung, optional Ablauf und Passwort,
 * Zusammenfassung und echte Empfängervorschau (dieselbe Regel wie für Linkgäste), dann Link erstellen/kopieren.
 * Darunter die Projektlinks mit ihren Linkgästen: Stufe ändern, kopieren, widerrufen. Online-Aktion (Adresse sofort).
 */
const key = (pid: string) => ['shares', pid, 'project-links'] as const;
const failed = (err: unknown) => toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
const LEVELS: GuestAccess[] = ['view', 'comment', 'edit'];
type Expiry = 'never' | '7' | '30' | 'date';
const expiresOn = (v: Expiry, date: string): string | null => (v === 'never' ? null : v === 'date' ? date || null : addDays(today(), Number(v) - 1));

export function ProjectLinks({ project, onBack }: { project: ProjectDto; onBack?: () => void }) {
  const q = useQuery({ queryKey: key(project.id), queryFn: () => api.get<{ items: ProjectLinkDto[] }>(`/api/projects/${project.id}/project-links`), staleTime: 10_000 });
  const items = q.data?.items ?? [];
  const live = items.filter((l) => !l.revokedAt);
  const [creating, setCreating] = useState(false);
  const show = creating || (!q.isPending && !live.length);
  return (
    <div className="space-y-4" data-project-links="">
      {project.sharing === 'off' ? (
        <Notice>{t('share.off')}</Notice>
      ) : show ? (
        <NewProjectLink project={project} onDone={() => setCreating(false)} onCancel={live.length ? () => setCreating(false) : undefined} />
      ) : (
        <Button variant="secondary" onClick={() => setCreating(true)}>
          <Globe2 className="size-4" aria-hidden /> {t('plink.new')}
        </Button>
      )}
      {live.length > 0 && (
        <section aria-label={t('plink.list')} className="space-y-2">
          <h3 className="text-sm font-medium">{t('plink.list')}</h3>
          <ul className="space-y-2">
            {live.map((l) => (
              <LinkRow key={l.id} project={project} link={l} />
            ))}
          </ul>
        </section>
      )}
      {onBack && (
        <Button variant="ghost" onClick={onBack}>
          {t('share.intent.back')}
        </Button>
      )}
    </div>
  );
}

function NewProjectLink({ project, onDone, onCancel }: { project: ProjectDto; onDone: () => void; onCancel?: () => void }) {
  const snap = useProjectSnapshot(project.id).data;
  const areas = snap?.areas ?? [];
  const teamOnly = areas.filter((a) => a.visibility === 'team').map((a) => a.name);
  const [access, setAccess] = useState<GuestAccess>('comment');
  // ADR 0235: Umfang (ganzes Projekt oder Bereiche) und Werkzeuge
  const [whole, setWhole] = useState(true);
  const [areaIds, setAreaIds] = useState<string[]>([]);
  const [tools, setTools] = useState<ToolChoice>(null);
  const choices = toolChoices(project.tools, 'link');
  const scopeOk = whole || areaIds.length > 0;
  const [label, setLabel] = useState('');
  const [expiry, setExpiry] = useState<Expiry>('30');
  const [date, setDate] = useState('');
  const [withPassword, setWithPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const r = await api.post<ProjectLinkDto>(`/api/projects/${project.id}/project-links`, { opId: newOpId(), access, label: label.trim(), expiresOn: expiresOn(expiry, date), password: withPassword ? password : null, wholeProject: whole, areaIds: whole ? [] : areaIds, tools });
      await queryClient.invalidateQueries({ queryKey: key(project.id) });
      if (r.url) await copyLink(r.url);
      toast(t('plink.created'));
      onDone();
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }
  const until = expiresOn(expiry, date);
  return (
    <div className="space-y-4" data-new-project-link="">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('plink.intro')}</p>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">{t('plink.level')}</legend>
        {LEVELS.map((l) => (
          <label key={l} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${access === l ? 'border-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-800'}`}>
            <input type="radio" name="plink-level" checked={access === l} onChange={() => setAccess(l)} className="mt-0.5 size-4 accent-[var(--color-accent)]" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">
                {t(`guests.access.${l}`)}
                {l === 'comment' && <span className="ml-2 text-xs font-normal text-zinc-500">{t('plink.recommended')}</span>}
              </span>
              <span className="block text-zinc-600 dark:text-zinc-400">{t(`plink.level.${l}`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <ScopeFields areas={areas} whole={whole} setWhole={setWhole} areaIds={areaIds} setAreaIds={setAreaIds} choices={choices} tools={tools} setTools={setTools} />
      <label className="block text-sm font-medium">
        {t('plink.label')}
        <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder={t('plink.labelPlaceholder')} className="mt-1" />
      </label>
      <div className="space-y-2">
        <p className="text-sm font-medium">{t('share.expiry')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label={t('share.expiry')} value={expiry} onChange={(e) => setExpiry(e.target.value as Expiry)}>
            <option value="7">{t('share.expiry.7')}</option>
            <option value="30">{t('share.expiry.30')}</option>
            <option value="never">{t('share.expiry.never')}</option>
            <option value="date">{t('share.expiry.date')}</option>
          </Select>
          {expiry === 'date' && <Input type="date" min={today()} aria-label={t('share.expiryDate')} value={date} onChange={(e) => setDate(e.target.value)} className="w-auto" />}
        </div>
      </div>
      <div className="space-y-2">
        <label className="flex min-h-10 items-center gap-3 text-sm">
          <input type="checkbox" checked={withPassword} onChange={(e) => setWithPassword(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          {t('share.withPassword')}
        </label>
        {withPassword && <Input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t('share.passwordPlaceholder')} aria-label={t('common.password')} maxLength={200} />}
      </div>
      <ShareSummary
        rows={[
          [t('share.sum.who'), withPassword ? t('plink.sum.whoPassword') : t('plink.sum.who')],
          [t('share.sum.what'), whole ? t('plink.sum.what', { name: project.name }) : t('plink.sum.whatAreas', { name: project.name, areas: areaNames(areas, areaIds) })],
          [t('share.sum.tools'), toolsText(tools, choices, project.order, 'link')],
          [t('share.sum.except'), teamOnly.length ? t('share.sum.exceptTeam', { areas: teamOnly.join(', ') }) : t('share.sum.exceptNone')],
          [t('share.sum.can'), `${t(`plink.level.${access}`)} ${t('plink.sum.never')}`],
          [t('share.sum.until'), !until ? (expiry === 'date' ? '–' : t('share.sum.untilRevoked')) : t('share.sum.untilDate', { date: formatDue(until) })],
          [t('share.sum.growing'), whole ? t('plink.sum.growing') : t('plink.sum.growingAreas')],
        ]}
      />
      <p className="text-xs text-zinc-500">{t('plink.hiddenVsRevoked')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="ghost" onClick={() => window.open(`/p/${project.id}?als=${encodeURIComponent(plannedPreviewId(access, whole, areaIds, toolsPreview(tools)))}`, '_blank', 'noopener')} data-plink-preview="">
          <Eye className="size-4" aria-hidden /> {t('plink.preview')}
        </Button>
        <Button variant="primary" busy={busy} disabled={!scopeOk || (withPassword && password.length < 4) || (expiry === 'date' && !date)} onClick={() => void create()}>
          <Globe2 className="size-4" aria-hidden /> {t('plink.create')}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
      </div>
    </div>
  );
}

const areaNames = (areas: AreaDto[], ids: string[]) => ids.map((id) => `„${areas.find((a) => a.id === id)?.name ?? '?'}“`).join(', ');

/** ADR 0235: ganzes Projekt oder Bereiche, dazu die Werkzeuge */
function ScopeFields(p: { areas: AreaDto[]; whole: boolean; setWhole: (v: boolean) => void; areaIds: string[]; setAreaIds: (v: string[]) => void; choices: ReturnType<typeof toolChoices>; tools: ToolChoice; setTools: (v: ToolChoice) => void }) {
  return (
    <div className="space-y-3" data-plink-scope="">
      {p.areas.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-medium">{t('plink.scope')}</legend>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="radio" name="plink-scope" checked={p.whole} onChange={() => p.setWhole(true)} /> {t('plink.scopeWhole')}
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="radio" name="plink-scope" checked={!p.whole} onChange={() => p.setWhole(false)} data-plink-areas="" /> {t('plink.scopeAreas')}
          </label>
          {!p.whole && <AreaChoice areas={p.areas} value={p.areaIds} onChange={p.setAreaIds} />}
        </fieldset>
      )}
      <ToolPicker choices={p.choices} value={p.tools} onChange={p.setTools} name="plink-tools" kind="link" />
    </div>
  );
}

function LinkScope({ project, link: l, onDone }: { project: ProjectDto; link: ProjectLinkDto; onDone: () => void }) {
  const areas = useProjectSnapshot(project.id).data?.areas ?? [];
  const [whole, setWhole] = useState(l.wholeProject);
  const [areaIds, setAreaIds] = useState<string[]>(l.areaIds);
  const [tools, setTools] = useState<ToolChoice>(l.tools);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api.patch(`/api/projects/${project.id}/project-links/${l.id}`, { opId: newOpId(), expectedVersion: l.version, patch: { wholeProject: whole, areaIds: whole ? [] : areaIds, tools } });
      toast(t('plink.scopeChanged'));
      onDone();
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
    await queryClient.invalidateQueries({ queryKey: key(project.id) });
  }
  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <ScopeFields areas={areas} whole={whole} setWhole={setWhole} areaIds={areaIds} setAreaIds={setAreaIds} choices={toolChoices(project.tools, 'link')} tools={tools} setTools={setTools} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} disabled={!whole && !areaIds.length} onClick={() => void save()}>
          {t('plink.scopeSave')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}

function LinkRow({ project, link: l }: { project: ProjectDto; link: ProjectLinkDto }) {
  const [confirm, setConfirm] = useState(false);
  const [scoping, setScoping] = useState(false);
  const areas = useProjectSnapshot(project.id).data?.areas ?? [];
  const choices = toolChoices(project.tools, 'link');
  async function setLevel(access: GuestAccess) {
    try {
      await api.patch(`/api/projects/${project.id}/project-links/${l.id}`, { opId: newOpId(), expectedVersion: l.version, patch: { access } });
      toast(t('plink.levelChanged', { level: t(`guests.access.${access}`) }));
    } catch (err) {
      failed(err);
    }
    await queryClient.invalidateQueries({ queryKey: key(project.id) });
  }
  async function revoke() {
    try {
      await api.del(`/api/projects/${project.id}/project-links/${l.id}`, { opId: newOpId() });
      toast(t('plink.revoked'));
    } catch (err) {
      failed(err);
    }
    await queryClient.invalidateQueries({ queryKey: key(project.id) });
  }
  const name = l.label || t('plink.unnamed');
  return (
    <li data-project-link={l.id} className="space-y-2 rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800">
      <div className="flex flex-wrap items-center gap-2">
        <Globe2 className="size-4 shrink-0 text-zinc-500" aria-hidden />
        <span className="min-w-0 flex-1 font-medium break-words">{name}</span>
        <Select aria-label={t('plink.levelOf', { name })} value={l.access} onChange={(e) => void setLevel(e.target.value as GuestAccess)} className="w-auto">
          {LEVELS.map((x) => (
            <option key={x} value={x}>
              {t(`guests.access.${x}`)}
            </option>
          ))}
        </Select>
      </div>
      <p className="text-xs text-zinc-500">
        {[
          l.expired ? t('share.expiredShort') : l.expiresOn ? t('share.until', { date: formatDue(l.expiresOn) }) : t('share.expiry.never'),
          ...(l.hasPassword ? [t('share.passwordOn')] : []),
          l.wholeProject ? t('plink.scopeWhole') : t('plink.sum.whatAreas', { name: project.name, areas: areaNames(areas, l.areaIds) }),
          ...(l.tools ? [t('guests.toolsShort', { list: toolsText(l.tools, choices, project.order, 'link') })] : []),
          t('plink.by', { name: l.createdByName ?? '?', when: formatWhen(l.createdAt) }),
          l.lastUsedAt ? t('plink.lastUsed', { when: formatWhen(l.lastUsedAt) }) : t('plink.unused'),
        ].join(' · ')}
      </p>
      {l.guests.length > 0 && (
        <p className="text-xs" data-plink-guests="">
          <span className="text-zinc-500">{t('plink.guests', { n: l.guests.length })} </span>
          {l.guests.map((g) => `${g.name}${g.active ? '' : ` (${t('plink.resting')})`}`).join(', ')}
          <span className="text-zinc-500"> · {t('plink.selfNamed')}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {l.url && (
          <Button variant="ghost" onClick={() => void copyLink(l.url!)} aria-label={t('share.copyOf', { name })}>
            <Copy className="size-4" aria-hidden /> {t('share.copy')}
          </Button>
        )}
        <Button variant="ghost" onClick={() => setScoping(!scoping)} aria-expanded={scoping} data-plink-edit-scope="">
          {t('plink.editScope')}
        </Button>
        <Button variant="danger" onClick={() => setConfirm(true)} aria-label={t('plink.revokeOf', { name })}>
          <Trash2 className="size-4" aria-hidden /> {t('plink.revoke')}
        </Button>
      </div>
      {scoping && <LinkScope project={project} link={l} onDone={() => setScoping(false)} />}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={t('plink.revokeTitle')}
        confirm={t('plink.revoke')}
        danger
        onConfirm={() => void revoke()}
      >
        {t('plink.revokeBody', { n: l.guests.filter((g) => g.active).length })}
      </ConfirmDialog>
    </li>
  );
}
