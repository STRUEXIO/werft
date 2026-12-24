import { WorkspaceMark } from './WorkspaceMark.js';
import { WorkspaceSymbol } from '../../ui/WorkspaceSymbol.js';
import { Copy, Send } from 'lucide-react';
import { ChatAccessButton } from '../messenger/ChatAccess.js';
import '../../i18n/deLazy.js';
import { BrandEditor } from '../admin/BrandEditor.js';
import { SettingsNav } from '../admin/SettingsNav.js';
import { ExternalAccess } from '../admin/ExternalAccess.js';
import { TeamsPanel } from './TeamsPanel.js';
import { DesignProjects } from './DesignProjects.js';
import { Link } from '@tanstack/react-router';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { InvitationDto, MemberDto, WorkspaceDto } from '@werft/contracts';
import { t, formatDate } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient, useInvitations, useConfig, useMe, useMembers, useWorkspace, type Snapshot } from '../../platform/queries.js';
import { realtime, useWorkspaceLive } from '../../platform/realtime.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { EmergencyCard } from './EmergencyCard.js';
import { ScimCard } from './ScimCard.js';
import { AuditPanel } from '../admin/AuditPanel.js';
import { DeliveriesPanel } from '../admin/DeliveriesPanel.js';
import { PolicyEditor } from '../admin/Policies.js';
import { SharedResources } from './SharedResources.js';
import { CalendarCard } from './CalendarCard.js';
import { TimeViewersCard } from './TimeViewersCard.js';
import { CapacitySwitchCard } from '../capacity/Availability.js';
import { TeamsChannelCard } from './TeamsChannelCard.js';
import { CommentTaskCard } from './CommentTaskCard.js';
import { IndustryCard } from './IndustryCard.js';
import { WorkspaceDeleteCard } from './Lifecycle.js';
import { copyText } from '../../platform/clipboard.js';

export function WorkspaceSettingsPage({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState('general');
  const ws = useWorkspace(workspaceId);
  const members = useMembers(workspaceId);
  const isAdmin = ws.data?.role === 'admin';
  const invitations = useInvitations(workspaceId, isAdmin);
  useWorkspaceLive(workspaceId, members.data?.cursor);

  // Zugriff entzogen (live oder beim Laden): zurück in die Lobby
  useEffect(
    () =>
      realtime.onRevoked((scope) => {
        if (scope.id === workspaceId) void navigate({ to: '/', search: { notice: 'revoked' } });
      }),
    [workspaceId, navigate],
  );
  useEffect(() => {
    if (ws.error instanceof ApiError && ws.error.status === 404) void navigate({ to: '/', search: { notice: 'revoked' } });
  }, [ws.error, navigate]);

  if (!ws.data) return <p>{t('common.loading')}</p>;
  return (
    <div className="space-y-6">
      <div><Link to="/arbeitsgruppen" className="inline-flex min-h-11 items-center gap-2 text-sm text-zinc-500 underline"><WorkspaceSymbol />{t('shell.workspaces')}</Link><h1 className="flex min-w-0 items-center gap-3 text-2xl font-semibold"><WorkspaceMark workspaceId={workspaceId} size="size-10" /><span className="min-w-0 break-words">{ws.data.name}</span></h1></div>
      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
        <SettingsNav value={tab} onChange={setTab} items={isAdmin ? [['general',t('admin.general')],['appearance',t('admin.appearance')],['members',t('admin.users')],['teams',t('admin.teams')],['projects',t('admin.projects')],['resources',t('sres.tab')],['calendar',t('wscal.tab')],['integrations',t('anav.integrations')],['access',t('admin.access')],['external',t('admin.external')]] : [['general',t('admin.general')],['members',t('admin.users')]]} />
        <div className="min-w-0 space-y-6">
          {tab === 'general' && (isAdmin ? <><RenameCard ws={ws.data} /><IndustryCard key={`ind-${ws.data.version}`} ws={ws.data} /><CommentTaskCard key={`ct-${ws.data.version}`} ws={ws.data} /><Card><CapacitySwitchCard workspaceId={workspaceId} /></Card><WorkspaceDeleteCard workspaceId={workspaceId} /></> : <Card>{ws.data.name}</Card>)}
          {tab === 'appearance' && isAdmin && <BrandEditor url={`/api/appearance/workspace/${workspaceId}`} />}
          {tab === 'members' && <><MembersCard workspaceId={workspaceId} members={members.data?.items ?? []} isAdmin={isAdmin} />{isAdmin && <InvitationsCard workspaceId={workspaceId} items={invitations.data?.items ?? []} />}{isAdmin && <ScimCard workspaceId={workspaceId} />}</>}
          {tab === 'teams' && isAdmin && <TeamsPanel workspaceId={workspaceId} />}
          {tab === 'projects' && isAdmin && <DesignProjects workspaceId={workspaceId} />}
          {tab === 'resources' && isAdmin && <SharedResources workspaceId={workspaceId} />}
          {tab === 'integrations' && isAdmin && <TeamsChannelCard workspaceId={workspaceId} />}
          {tab === 'calendar' && isAdmin && <CalendarCard key={ws.data.version} ws={ws.data} />}
          {tab === 'access' && isAdmin && <><PolicyEditor url={`/api/workspaces/${workspaceId}/policies`} title={t('policy.title')} intro={t('policy.workspaceIntro')} /><TimeViewersCard workspaceId={workspaceId} members={members.data?.items ?? []} /><TimeViewersCard kind="capacity" workspaceId={workspaceId} members={members.data?.items ?? []} /><EmergencyCard workspaceId={workspaceId} /><AuditPanel base={`/api/workspaces/${workspaceId}/audit`} /><DeliveriesPanel base={`/api/workspaces/${workspaceId}/deliveries`} /></>}
          {tab === 'external' && isAdmin && <ExternalAccess initialWorkspace={workspaceId} />}
        </div>
      </div>
    </div>
  );
}

function RenameCard({ ws }: { ws: WorkspaceDto }) {
  const [name, setName] = useState(ws.name);
  const [base, setBase] = useState(ws.version);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  // Live-Änderungen anderer übernehmen, solange hier nichts Eigenes eingetippt ist
  const [seen, setSeen] = useState(ws);
  if (seen !== ws) {
    if (name === seen.name) setName(ws.name);
    if (ws.version > base && name === seen.name) setBase(ws.version);
    setSeen(ws);
  }
  const dirty = name.trim() !== ws.name;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.patch<WorkspaceDto>(`/api/workspaces/${ws.id}`, { opId: newOpId(), expectedVersion: base, patch: { name: name.trim() } });
      queryClient.setQueryData(keys.workspace(ws.id), r);
      void queryClient.invalidateQueries({ queryKey: keys.me });
      setBase(r.version);
      setMsg({ kind: 'success', text: t('common.save') + ' ✓' });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'version_conflict') {
        // Konflikt: aktuellen Stand übernehmen, eigene Eingabe bleibt als Entwurf im Feld
        const current = err.body.current as WorkspaceDto;
        queryClient.setQueryData(keys.workspace(ws.id), current);
        setBase(current.version);
        setMsg({ kind: 'error', text: t('ws.conflict') });
      } else setMsg({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={save} className="flex flex-wrap items-end gap-3">
        <div className="min-w-60 flex-1">
          <Field label={t('ws.name')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </Field>
        </div>
        <Button type="submit" variant="primary" busy={busy} disabled={!dirty}>
          {t('common.save')}
        </Button>
        {msg && (
          <div className="w-full">
            <Notice kind={msg.kind}>{msg.text}</Notice>
          </div>
        )}
      </form>
    </Card>
  );
}

function MembersCard({ workspaceId, members, isAdmin }: { workspaceId: string; members: MemberDto[]; isAdmin: boolean }) {
  const me = useMe();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  async function update(m: MemberDto, patch: Partial<Pick<MemberDto, 'role' | 'suspended'>>) {
    setError(null);
    try {
      const r = await api.patch<MemberDto>(`/api/workspaces/${workspaceId}/members/${m.userId}`, { opId: newOpId(), expectedVersion: m.version, patch });
      queryClient.setQueryData<Snapshot<MemberDto>>(keys.members(workspaceId), (old) => (old ? { ...old, items: old.items.map((x) => (x.userId === r.userId && x.version < r.version ? r : x)) } : old));
    } catch (err) {
      setError((err as Error).message);
      void queryClient.invalidateQueries({ queryKey: keys.members(workspaceId) });
    }
  }

  async function remove(m: MemberDto) {
    setError(null);
    try {
      await api.del(`/api/workspaces/${workspaceId}/members/${m.userId}`, { opId: newOpId() });
      if (m.userId === me.data?.user.id) {
        await queryClient.invalidateQueries({ queryKey: keys.me });
        await navigate({ to: '/' });
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-semibold">{t('ws.members')}</h2>
      {error && <Notice kind="error">{error}</Notice>}
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {members.map((m) => {
          const self = m.userId === me.data?.user.id;
          return (
            <li key={m.userId} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">
                  {m.name} {self && <span className="text-sm font-normal text-zinc-500">({t('ws.you')})</span>}
                  {m.suspended && <span className="ml-2 rounded bg-red-50 px-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">{t('ws.suspended')}</span>}
                </div>
                <div className="truncate text-sm text-zinc-500">{m.email}</div>
              </div>
              {isAdmin ? (
                <>
                  <Select aria-label={t('ws.inviteRole')} value={m.role} onChange={(e) => void update(m, { role: e.target.value as MemberDto['role'] })}>
                    {m.role === 'guest' && <option value="guest" disabled>{t('ws.role.guest')}</option>}
                    <option value="member">{t('ws.role.member')}</option>
                    <option value="admin">{t('ws.role.admin')}</option>
                  </Select>
                  {!self && (
                    <Button variant="ghost" onClick={() => void update(m, { suspended: !m.suspended })}>
                      {m.suspended ? t('ws.unsuspend') : t('ws.suspend')}
                    </Button>
                  )}
                  <Button variant="danger" onClick={() => void remove(m)}>
                    {self ? t('ws.leave') : t('ws.remove')}
                  </Button>
                  <ChatAccessButton userId={m.userId} name={m.name} workspaceId={workspaceId} />
                </>
              ) : (
                <>
                  <span className="text-sm text-zinc-500">{t(`ws.role.${m.role}`)}</span>
                  {self && (
                    <Button variant="danger" onClick={() => void remove(m)}>
                      {t('ws.leave')}
                    </Button>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function InvitationsCard({ workspaceId, items }: { workspaceId: string; items: InvitationDto[] }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [created, setCreated] = useState<InvitationDto | null>(null);
  const [sending, setSending] = useState(false), [queued, setQueued] = useState(false);
  const [sendOp, setSendOp] = useState('');
  const config = useConfig();

  async function invite(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setLink(null);
    setCopied(false); setQueued(false); setCreated(null);
    try {
      const r = await api.post<{ invitation: InvitationDto; acceptUrl?: string }>(`/api/workspaces/${workspaceId}/invitations`, { opId: newOpId(), email, role, sendEmail: false });
      setLink(r.acceptUrl ?? null);
      setCreated(r.invitation); setSendOp(newOpId());
      setEmail('');
      void queryClient.invalidateQueries({ queryKey: keys.invitations(workspaceId) });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendMail() {
    if (!link || !created || sending || queued) return;
    setSending(true); setError(null);
    try {
      // Der Einladungs-Token bleibt ausschließlich im Arbeitsspeicher, nie im dauerhaften Ausgangskorb.
      await api.post('/api/workspaces/' + workspaceId + '/invitations/' + created.id + '/send', { opId: sendOp, token: new URL(link).pathname.split('/').at(-1) });
      setQueued(true);
    } catch (err) { setError((err as Error).message); }
    finally { setSending(false); }
  }

  async function revoke(id: string) {
    try {
      await api.del(`/api/workspaces/${workspaceId}/invitations/${id}`, { opId: newOpId() });
      void queryClient.invalidateQueries({ queryKey: keys.invitations(workspaceId) });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Card className="space-y-4">
      <h2 className="text-lg font-semibold">{t('ws.invitations')}</h2>
      <form onSubmit={invite} className="flex flex-wrap items-end gap-3">
        <div className="min-w-60 flex-1">
          <Field label={t('common.email')}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
        </div>
        <Select aria-label={t('ws.inviteRole')} value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
          <option value="member">{t('ws.role.member')}</option>
          <option value="admin">{t('ws.role.admin')}</option>
        </Select>
        <Button type="submit" variant="primary" busy={busy}>
          {t('ws.createInviteLink')}
        </Button>
      </form>
      {error && <Notice kind="error">{error}</Notice>}
      {link && created && (
        <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-700 dark:bg-zinc-900">
          <p className="break-words font-medium">{t('ws.inviteReady', { email: created.email })}</p>
          <p className="text-sm text-zinc-500">{t('ws.inviteChoice')}</p>
          <Input readOnly aria-label={t('ws.inviteLink')} value={link} onFocus={e => e.currentTarget.select()} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => { void copyText(link).then((ok) => { if (ok) setCopied(true); else setError(t('ws.copyFailed')); }); }}><Copy className="size-4" />{copied ? t('ws.copied') : t('ws.copyInviteLink')}</Button>
            <Button variant="primary" busy={sending} disabled={!config.data?.mailEnabled || queued} onClick={() => void sendMail()}><Send className="size-4" />{t(queued ? 'ws.mailQueuedButton' : 'ws.sendInviteMail')}</Button>
          </div>
          {queued ? <Notice kind="success">{t('ws.mailQueued')}</Notice> : <p className="text-sm text-zinc-500">{t(config.data?.mailEnabled ? 'ws.notMailed' : 'ws.mailUnavailable')}</p>}
        </div>
      )}
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {items.map((i) => (
          <li key={i.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate">{i.email}</div>
              <div className="text-sm text-zinc-500">
                {t(`ws.role.${i.role}`)} · {t('ws.expires', { date: formatDate(i.expiresAt) })}
              </div>
            </div>
            <Button variant="ghost" onClick={() => void revoke(i.id)}>
              {t('ws.revoke')}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
