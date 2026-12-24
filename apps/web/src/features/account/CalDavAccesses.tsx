import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, Copy, Download } from 'lucide-react';
import { CALDAV_DEFAULT_SETTINGS, type CalDavAccessCreatedDto, type CalDavAccessDto, type CalDavScope, type CalDavSettings, type ProjectCardDto, type WorkspaceDto } from '@werft/contracts';
import { formatWhen, locale, t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { queryClient, useMe } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';

export const CALDAV_KEY = ['me', 'caldav'] as const;
type List = { items: CalDavAccessDto[]; server: string };
export const useCalDavAccesses = (enabled = true) => useQuery({ queryKey: CALDAV_KEY, queryFn: () => api.get<List>('/api/me/caldav'), enabled });

const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
const live = (x: CalDavAccessDto) => !x.revokedAt && (!x.expiresAt || x.expiresAt > new Date().toISOString());

/** Apple configuration profile (iPhone, iPad, Mac): adds the CalDAV account with one tap – built here, never stored */
function mobileconfig(created: CalDavAccessCreatedDto): string {
  const u = new URL(created.server);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const id = created.access.id;
  const name = `Werft – ${created.access.name}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadContent</key><array><dict>
<key>CalDAVAccountDescription</key><string>${esc(name)}</string>
<key>CalDAVHostName</key><string>${esc(u.hostname)}</string>
<key>CalDAVPort</key><integer>${u.port || (u.protocol === 'https:' ? 443 : 80)}</integer>
<key>CalDAVUseSSL</key><${u.protocol === 'https:' ? 'true' : 'false'}/>
<key>CalDAVPrincipalURL</key><string>${esc(`${u.pathname}principals/${id}/`)}</string>
<key>CalDAVUsername</key><string>${esc(created.username)}</string>
<key>CalDAVPassword</key><string>${esc(created.secret ?? '')}</string>
<key>PayloadDisplayName</key><string>${esc(name)}</string>
<key>PayloadIdentifier</key><string>werft.caldav.${id}</string>
<key>PayloadType</key><string>com.apple.caldav.account</string>
<key>PayloadUUID</key><string>${id.toUpperCase()}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></array>
<key>PayloadDisplayName</key><string>${esc(name)}</string>
<key>PayloadIdentifier</key><string>werft.caldav.profile.${id}</string>
<key>PayloadRemovalDisallowed</key><false/>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadUUID</key><string>${newUuid().toUpperCase()}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></plist>
`;
}

function CopyLine({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  return (
    <span className="mt-1 flex items-center gap-2">
      <span className="w-28 shrink-0 text-xs text-zinc-500">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded bg-zinc-100 px-2 py-1 text-xs dark:bg-zinc-800" {...(secret ? { 'data-caldav-secret': '' } : {})}>
        {value}
      </code>
      <Button variant="ghost" aria-label={t('caldav.copyOf', { what: label })} onClick={() => void copyText(value).then((ok) => { if (ok) toast(t('tokens.copied')); })}>
        <Copy className="size-4" aria-hidden />
      </Button>
    </span>
  );
}

/**
 * ADR 0370: CalDAV accesses – projects as lists in task apps (Apple Reminders, DAVx5, Thunderbird, Home Assistant).
 * Create with projects and settings, show address, user name and password exactly once (and an Apple profile),
 * change projects and settings later, revoke.
 */
export function CalDavAccesses() {
  const me = useMe();
  const q = useCalDavAccesses();
  const memberOf = (me.data?.workspaces ?? []).filter((w) => w.role && w.role !== 'guest');
  const [editing, setEditing] = useState<CalDavAccessDto | 'new' | null>(null);
  const [created, setCreated] = useState<CalDavAccessCreatedDto | null>(null);
  const items = (q.data?.items ?? []).filter(live);
  async function revoke(x: CalDavAccessDto) {
    try {
      await api.post(`/api/me/caldav/${x.id}/revoke`, {});
      void queryClient.invalidateQueries({ queryKey: CALDAV_KEY });
      toast(t('caldav.revoked', { name: x.name }));
    } catch (e) {
      fail(e);
    }
  }
  function download(c: CalDavAccessCreatedDto) {
    const url = URL.createObjectURL(new Blob([mobileconfig(c)], { type: 'application/x-apple-aspen-config' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `Werft-${c.access.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'CalDAV'}.mobileconfig`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return (
    <DetailSection id="profile-caldav" title={t('caldav.title')} icon={CalendarCheck} data-caldav="">
      <p className="text-xs text-zinc-500">{t('caldav.intro')}</p>
      {created?.secret && (
        <Notice kind="success" data-caldav-created="">
          <span className="block text-sm font-medium">{t('caldav.once')}</span>
          <CopyLine label={t('caldav.server')} value={created.server} />
          <CopyLine label={t('caldav.username')} value={created.username} />
          <CopyLine label={t('caldav.password')} value={created.secret} secret />
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => download(created)}>
              <Download className="size-4" aria-hidden /> {t('caldav.profile')}
            </Button>
            <span className="text-xs text-zinc-500">{t('caldav.profileHint')}</span>
          </span>
        </Notice>
      )}
      {items.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {items.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-caldav-access={x.name}>
              <span className="min-w-0 flex-1">
                <span className="font-medium">{x.name}</span>
                <span className="block text-xs text-zinc-500">
                  {[
                    memberOf.length > 1 ? memberOf.find((w) => w.id === x.workspaceId)?.name : null,
                    t('caldav.projects', { n: String(x.projectIds.length) }),
                    t(`tokens.scope.${x.scope}`),
                    x.expiresAt ? t('tokens.until', { date: new Date(x.expiresAt).toLocaleDateString(locale) }) : null,
                    x.lastUsedAt ? t('tokens.used', { when: formatWhen(x.lastUsedAt) }) : t('tokens.unused'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {x.disabled && <span className="block text-xs text-amber-700 dark:text-amber-400">{t('caldav.disabled')}</span>}
              </span>
              <Button variant="ghost" onClick={() => setEditing(x)}>
                {t('caldav.edit')}
              </Button>
              <Button variant="ghost" onClick={() => void revoke(x)}>
                {t('tokens.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <AccessForm
          key={editing === 'new' ? 'new' : editing.id}
          access={editing === 'new' ? null : editing}
          workspaces={memberOf}
          onDone={(c) => {
            setEditing(null);
            if (c) setCreated(c);
            void queryClient.invalidateQueries({ queryKey: CALDAV_KEY });
          }}
        />
      ) : (
        <Button onClick={() => (setCreated(null), setEditing('new'))} disabled={!memberOf.length}>
          {t('caldav.create')}
        </Button>
      )}
    </DetailSection>
  );
}

function AccessForm({ access, workspaces, onDone }: { access: CalDavAccessDto | null; workspaces: WorkspaceDto[]; onDone: (created: CalDavAccessCreatedDto | null) => void }) {
  const [name, setName] = useState(access?.name ?? '');
  const [workspaceId, setWorkspaceId] = useState(access?.workspaceId ?? workspaces[0]?.id ?? '');
  const [projectIds, setProjectIds] = useState<string[]>(access?.projectIds ?? []);
  const [settings, setSettings] = useState<CalDavSettings>(access?.settings ?? CALDAV_DEFAULT_SETTINGS);
  const [scope, setScope] = useState<CalDavScope>(access?.scope ?? 'write');
  const [days, setDays] = useState('365');
  const [busy, setBusy] = useState(false);
  const projects = useQuery({
    queryKey: ['ws', workspaceId, 'projects'],
    queryFn: () => api.get<{ items: ProjectCardDto[] }>(`/api/workspaces/${workspaceId}/projects`),
    enabled: !!workspaceId,
    select: (d) => d.items.filter((p) => p.role !== 'guest' && !p.archived),
  });
  const set = <K extends keyof CalDavSettings>(k: K, v: CalDavSettings[K]) => setSettings((s) => ({ ...s, [k]: v }));
  const toggle = (id: string, on: boolean) => {
    setProjectIds((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));
    if (!on && settings.defaultProjectId === id) set('defaultProjectId', null);
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (access) {
        await api.patch(`/api/me/caldav/${access.id}`, { opId: newOpId(), expectedVersion: access.version, patch: { name: name.trim(), scope, projectIds, settings } });
        toast(t('caldav.saved'));
        onDone(null);
      } else {
        onDone(await api.post<CalDavAccessCreatedDto>('/api/me/caldav', { opId: newOpId(), id: newUuid(), workspaceId, name: name.trim(), scope, expiresInDays: days ? Number(days) : null, projectIds, settings }));
      }
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  const label = 'block space-y-1 text-sm';
  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-caldav-form="">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={`${label} sm:col-span-2`}>
          <span className="font-medium">{t('caldav.name')}</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder={t('caldav.namePlaceholder')} className="w-full" />
        </label>
        {!access && workspaces.length > 1 && (
          <label className={`${label} sm:col-span-2`}>
            <span className="font-medium">{t('caldav.workspace')}</span>
            <Select className="w-full" value={workspaceId} onChange={(e) => (setWorkspaceId(e.target.value), setProjectIds([]), set('defaultProjectId', null))}>
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </label>
        )}
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('caldav.projectsLegend')}</legend>
        <p className="text-xs text-zinc-500">{t('caldav.projectsHint')}</p>
        <div className="grid max-h-56 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
          {(projects.data ?? []).map((p) => (
            <label key={p.id} className="flex min-h-11 items-center gap-2 rounded-lg px-2 hover:bg-zinc-50 dark:hover:bg-zinc-900">
              <input type="checkbox" checked={projectIds.includes(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} className="size-4" />
              <span className="truncate">{p.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={label}>
          <span className="font-medium">{t('caldav.myDay')}</span>
          <Select className="w-full" value={settings.myDay} onChange={(e) => set('myDay', e.target.value as CalDavSettings['myDay'])}>
            <option value="selected">{t('caldav.myDay.selected')}</option>
            <option value="all">{t('caldav.myDay.all')}</option>
            <option value="off">{t('caldav.myDay.off')}</option>
          </Select>
        </label>
        <label className={label}>
          <span className="font-medium">{t('caldav.tasks')}</span>
          <Select className="w-full" value={settings.tasks} onChange={(e) => set('tasks', e.target.value as CalDavSettings['tasks'])}>
            <option value="mine">{t('caldav.tasks.mine')}</option>
            <option value="open">{t('caldav.tasks.open')}</option>
          </Select>
        </label>
        <label className={label}>
          <span className="font-medium">{t('caldav.doneDays')}</span>
          <Select className="w-full" value={String(settings.doneDays)} onChange={(e) => set('doneDays', Number(e.target.value) as CalDavSettings['doneDays'])}>
            <option value="0">{t('caldav.doneDays.0')}</option>
            <option value="1">{t('caldav.doneDays.1')}</option>
            <option value="7">{t('caldav.doneDays.7')}</option>
          </Select>
        </label>
        <label className={label}>
          <span className="font-medium">{t('caldav.defaultProject')}</span>
          <Select className="w-full" value={settings.defaultProjectId ?? ''} onChange={(e) => set('defaultProjectId', e.target.value || null)}>
            <option value="">{t('caldav.defaultProject.none')}</option>
            {(projects.data ?? [])
              .filter((p) => projectIds.includes(p.id))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </Select>
        </label>
        <label className={label}>
          <span className="font-medium">{t('tokens.scope')}</span>
          <Select className="w-full" value={scope} onChange={(e) => setScope(e.target.value as CalDavScope)}>
            <option value="write">{t('caldav.scope.write')}</option>
            <option value="read">{t('caldav.scope.read')}</option>
          </Select>
        </label>
        {!access && (
          <label className={label}>
            <span className="font-medium">{t('tokens.expires')}</span>
            <Select className="w-full" value={days} onChange={(e) => setDays(e.target.value)}>
              {['30', '90', '365', ''].map((d) => (
                <option key={d} value={d}>
                  {d ? t('tokens.days', { n: d }) : t('tokens.never')}
                </option>
              ))}
            </Select>
          </label>
        )}
      </div>
      <div className="space-y-1">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={settings.onlyDue} onChange={(e) => set('onlyDue', e.target.checked)} className="size-4" />
          {t('caldav.onlyDue')}
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={settings.description} onChange={(e) => set('description', e.target.checked)} className="size-4" />
          {t('caldav.description')}
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !workspaceId}>
          {access ? t('common.save') : t('caldav.createSubmit')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onDone(null)}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** ADR 0370: entry from the project – show this project as a list in one of my CalDAV accesses */
export function CalDavProjectToggle({ projectId, workspaceId }: { projectId: string; workspaceId: string | undefined }) {
  const q = useCalDavAccesses(!!workspaceId);
  const mine = (q.data?.items ?? []).filter((x) => live(x) && x.workspaceId === workspaceId);
  async function toggle(x: CalDavAccessDto, on: boolean) {
    try {
      await api.put(`/api/me/caldav/${x.id}/projects/${projectId}`, { opId: newOpId(), on });
      void queryClient.invalidateQueries({ queryKey: CALDAV_KEY });
      toast(t(on ? 'caldav.added' : 'caldav.removed', { name: x.name }));
    } catch (e) {
      fail(e);
    }
  }
  if (!workspaceId || q.isLoading) return null;
  return (
    <div className="space-y-1 border-t border-zinc-200 pt-4 dark:border-zinc-800" data-caldav-project="">
      <p className="text-sm font-medium">{t('caldav.inProject')}</p>
      <p className="text-xs text-zinc-500">{mine.length ? t('caldav.inProjectHint') : t('caldav.inProjectNone')}</p>
      {mine.map((x) => (
        <label key={x.id} className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={x.projectIds.includes(projectId)} onChange={(e) => void toggle(x, e.target.checked)} className="size-4" />
          {x.name}
        </label>
      ))}
    </div>
  );
}
