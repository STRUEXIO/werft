import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UserRound, Building2, Users, ShieldCheck, Mail, Monitor, Settings2, Bell, Database } from 'lucide-react';
import { ADMIN_SCOPES, type AdminScope, type AdminUserDto, type AdminUserDetailDto, type AdminUserTeamsDto } from '@werft/contracts';
import { useConfig, useMe } from '../../platform/queries.js';
import { api } from '../../platform/api.js';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import { Button, Field, Input, Notice } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { ContentGroup, contentItemClass } from '../../ui/ContentGroup.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { ImagePicker, useSettingsSave } from './forms.js';
import { useUserAction } from './userActions.js';
import { UserWorkspaces } from './UserWorkspaces.js';
import { UserNotify } from './UserNotify.js';
import { ChatAccessButton } from '../messenger/ChatAccess.js';
import { PersonalData } from '../account/PersonalData.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
export function UserAdminButton({ user }: { user: AdminUserDto }) {
 const [open, setOpen] = useState(false);
 return <><Button onClick={() => setOpen(true)}><Settings2 className="size-4" aria-hidden />{t('admin.managePerson')}</Button>{open && <Sheet open wide tinted title={t('admin.personTitle', { name: user.name })} onClose={() => setOpen(false)}><UserAdmin userId={user.id} onDeleted={() => { setOpen(false); toast(t('privacy.deleted')); void queryClient.invalidateQueries({ queryKey: ['admin'] }); }} /></Sheet>}</>;
}
function UserAdmin({ userId, onDeleted }: { userId: string; onDeleted: () => void }) {
 const q = useQuery({ queryKey: ['admin', 'userDetails', userId], queryFn: () => api.get<AdminUserDetailDto>('/api/admin/users/' + encodeURIComponent(userId) + '/details') });
 const [tab, setTab] = useState('profile');
 const tabs = [{ id: 'profile', icon: UserRound }, { id: 'workspaces', icon: Building2 }, { id: 'teams', icon: Users }, { id: 'notify', icon: Bell }, { id: 'security', icon: ShieldCheck }];
 return <div className="space-y-4">
  <nav aria-label={t('admin.personSections')} className="flex flex-wrap gap-2">{tabs.map(({ id, icon: Icon }) => <Button key={id} aria-current={id === tab ? 'page' : undefined} variant={id === tab ? 'primary' : 'secondary'} onClick={() => setTab(id)}><Icon className="size-4" aria-hidden />{t(('admin.personTab.' + id) as MessageKey)}</Button>)}</nav>
  {q.isError ? <LoadError onRetry={() => void q.refetch()} /> : !q.data ? <ViewSkeleton kind="cards" /> : <>
   <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-950"><p className="break-words font-semibold">{q.data.name}</p><p className="break-all text-sm text-zinc-500">{q.data.email}</p><p className="mt-2 text-xs text-zinc-500">{t(q.data.linkGuest ? 'admin.linkGuestAccount' : q.data.emailVerified ? 'admin.confirmedAccount' : 'admin.unconfirmedAccount')} · {t('admin.registeredAt', { date: new Date(q.data.createdAt).toLocaleDateString(locale) })}</p></div>
   <div hidden={tab !== 'profile'}><Profile user={q.data} /></div>
   {tab === 'workspaces' && <UserWorkspaces userId={userId} />}
   {tab === 'teams' && <UserTeams userId={userId} />}
   {tab === 'notify' && <UserNotify userId={userId} name={q.data.name} />}
   {tab === 'security' && <Security user={q.data} onDeleted={onDeleted} />}
  </>}
 </div>;
}
function Profile({ user }: { user: AdminUserDetailDto }) {
 const [name, setName] = useState(user.name), [image, setImage] = useState(user.image), [email, setEmail] = useState('');
 const action = useUserAction(user.id);
 const profile = useSettingsSave('/api/admin/users/' + encodeURIComponent(user.id) + '/profile', user.updatedAt);
 return <div className="space-y-4">
  <ContentGroup title={t('admin.personTab.profile')} icon={UserRound} level={3}><form className="space-y-4" onSubmit={e => { e.preventDefault(); void profile.save({ name, image }); }}>
   <Field label={t('common.name')}><Input aria-label={t('common.name')} value={name} required maxLength={100} onChange={e => setName(e.target.value)} /></Field>
   <ImagePicker label={t('profile.image')} hint={t('profile.imageHint')} value={image} onChange={setImage} />
   <Button variant="primary" type="submit" busy={profile.busy} disabled={name === user.name && image === user.image}>{t('common.save')}</Button>
  {profile.feedback}</form></ContentGroup>
  {!user.linkGuest && <ContentGroup title={t('admin.changeEmail')} icon={Mail} level={3}><form className="space-y-4" onSubmit={e => { e.preventDefault(); void action.run('/email-change', 'POST', { expectedVersion: user.updatedAt, email }, t('admin.emailQueued')).then(ok => { if (ok) setEmail(''); }); }}>
   <p className="text-sm text-zinc-500">{t('admin.emailChangeHint')}</p><Field label={t('admin.newEmail')}><Input aria-label={t('admin.newEmail')} type="email" required value={email} onChange={e => setEmail(e.target.value)} /></Field>
   <Button type="submit" busy={action.busy} disabled={!email || email === user.email}>{t('admin.requestEmail')}</Button>
  </form></ContentGroup>}
  {action.feedback}
 </div>;
}
function Security({ user, onDeleted }: { user: AdminUserDetailDto; onDeleted: () => void }) {
 const action = useUserAction(user.id), [end, setEnd] = useState(false), [admin, setAdmin] = useState(user.isInstanceAdmin);
 const [scopes, setScopes] = useState<AdminScope[]>(user.adminScopes ?? []);
 const role = useSettingsSave('/api/admin/users/' + encodeURIComponent(user.id), user.updatedAt);
 // ADR 0282: only full instance admins grant administration rights
 const me = useMe().data;
 const config = useConfig().data;
 const providers = user.eligibleProviders ?? [];
 const [confirmBlock, setConfirmBlock] = useState(false);
 const full = !!me?.user.isInstanceAdmin;
 const same = admin === user.isInstanceAdmin && [...scopes].sort().join() === [...(user.adminScopes ?? [])].sort().join();
 return <div className="space-y-4">
  {full && <ContentGroup title={t('admin.instanceAdmin')} icon={ShieldCheck} level={3}><form className="space-y-3" onSubmit={e => { e.preventDefault(); void role.save({ isInstanceAdmin: admin, adminScopes: admin ? [] : scopes }); }}><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={admin} disabled={user.linkGuest || !user.emailVerified} onChange={e => setAdmin(e.target.checked)} />{t('admin.instanceAdmin')}</label><p className="text-sm text-zinc-500">{t('admin.instanceRoleHint')}</p>
   {!admin && <fieldset className="space-y-1" data-admin-scopes=""><legend className="text-sm font-medium">{t('delegate.title')}</legend><p className="text-xs text-zinc-500">{t('delegate.hint')}</p>{ADMIN_SCOPES.map(s => <label key={s} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={scopes.includes(s)} disabled={user.linkGuest || !user.emailVerified} onChange={e => setScopes(e.target.checked ? [...scopes, s] : scopes.filter(x => x !== s))} />{t(`delegate.${s}` as 'delegate.users')}</label>)}</fieldset>}
   <Button type="submit" busy={role.busy} disabled={same}>{t('common.save')}</Button>{role.feedback}</form></ContentGroup>}
  <ContentGroup title={t('admin.loginMethods')} icon={ShieldCheck} level={3}><p className="text-sm">{t('admin.loginSummary', { password: t(user.hasPassword ? 'admin.yes' : 'admin.no'), passkeys: user.passkeyCount, providers: user.providerCount })}</p><div className="space-y-2 text-sm" data-login-scope="">
    {user.loginBlocked ? <Notice kind="error">{t('admin.signInBlocked')}</Notice> : <>
      {config && <p>{t('admin.localSignIn', {
        password: t(user.hasPassword ? 'admin.yes' : 'admin.no'),
        passkey: t(config.passkeys && user.passkeyCount ? 'admin.yes' : 'admin.no'),
        email: t(config.mailEnabled && !user.linkGuest ? 'admin.yes' : 'admin.no'),
      })}</p>}
      <p>{t('admin.eligibleProviders', { names: providers.map(p => p.label + ' (' + p.protocol.toUpperCase() + ')').join(', ') || '–' })}</p>
      <p>{t('admin.mfaScope')}</p>
    </>}
  </div><p className="text-sm text-zinc-500">{t('admin.resetMailHint')}</p><Button disabled={user.linkGuest || !user.emailVerified} busy={action.busy} onClick={() => void action.run('/password-mail', 'POST', { expectedVersion: user.updatedAt }, t('admin.resetQueued'))}><Mail className="size-4" aria-hidden />{t('admin.sendReset')}</Button></ContentGroup>
  {full && me?.user.id !== user.id && !user.linkGuest && !user.isInstanceAdmin &&
    <ContentGroup title={t(user.loginBlocked ? 'admin.unblockLogin' : 'admin.blockLogin')} icon={ShieldCheck} level={3}>
      <p className="text-sm">{t(user.loginBlocked ? 'admin.unblockScope' : 'admin.blockScope')}</p>
      {confirmBlock ? <div className="flex gap-2">
        <Button busy={action.busy} onClick={() => void action.run('/login-block', 'POST', { expectedVersion: user.updatedAt, blocked: !user.loginBlocked }).then(ok => { if (ok) setConfirmBlock(false); })}>{t('common.save')}</Button>
        <Button onClick={() => setConfirmBlock(false)}>{t('common.cancel')}</Button>
      </div> : <Button onClick={() => setConfirmBlock(true)}>{t(user.loginBlocked ? 'admin.unblockLogin' : 'admin.blockLogin')}</Button>}
    </ContentGroup>}
  <ContentGroup title={t('admin.sessions')} icon={Monitor} count={user.sessionCount} level={3}><p className="text-sm text-zinc-500">{t('admin.sessionsHint')}</p>{end ? <div className="space-y-3"><Notice>{t('admin.endSessionsConfirm')}</Notice><div className="flex flex-wrap gap-2"><Button busy={action.busy} onClick={() => void action.run('/end-sessions', 'POST', { expectedVersion: user.updatedAt }, t('admin.sessionsEnded')).then(ok => { if (ok) setEnd(false); })}>{t('admin.endSessions')}</Button><Button onClick={() => setEnd(false)}>{t('common.cancel')}</Button></div></div> : <Button disabled={!user.sessionCount} onClick={() => setEnd(true)}>{t('admin.endSessions')}</Button>}</ContentGroup>
  <ContentGroup title={t('admin.chatVisibility')} icon={Users} level={3}><ChatAccessButton userId={user.id} name={user.name} /></ContentGroup>
  {/* F14 (ADR 0287): Information and deletion by the user administration (own account in profile) */}
  {me?.user.id !== user.id && <ContentGroup title={t('privacy.titleAdmin')} icon={Database} level={3}><PersonalData base={'/api/admin/users/' + encodeURIComponent(user.id)} email={user.email} self={false} onDeleted={onDeleted} /></ContentGroup>}
  {action.feedback}
 </div>;
}
function UserTeams({ userId }: { userId: string }) {
 const q = useQuery({ queryKey: ['admin', 'userTeams', userId], queryFn: () => api.get<AdminUserTeamsDto>('/api/admin/users/' + encodeURIComponent(userId) + '/teams') });
 const action = useUserAction(userId);
 const groups = [...new Set(q.data?.items.map(x => x.workspaceId) ?? [])];
 return <div className="space-y-4"><p className="text-sm text-zinc-500">{t('admin.personTeamsHint')}</p>{q.isError ? <LoadError onRetry={() => void q.refetch()} /> : !q.data ? <ViewSkeleton kind="cards" /> : !groups.length ? <Notice>{t('admin.noUserTeams')}</Notice> : groups.map(id => {
  const items = q.data.items.filter(x => x.workspaceId === id);
  return <ContentGroup key={id} title={items[0]!.workspaceName} icon={Building2} level={3} count={items.filter(x => x.member).length}><ul className="space-y-2">{items.map(team => <li className={contentItemClass} key={team.id}><div className="flex flex-wrap items-center gap-2"><div className="min-w-0 flex-1"><p className="break-words font-medium">{team.name}</p><p className="text-xs text-zinc-500">{t(team.member ? 'admin.inTeam' : 'admin.notInTeam')}{team.archived && ' · ' + t('admin.assignmentArchived')}</p></div><Button busy={action.busy} disabled={!team.member && !team.canJoin} onClick={() => void action.run('/teams/' + team.id, 'PUT', { expectedVersion: team.version, member: !team.member })}>{t(team.member ? 'admin.removeTeam' : 'admin.addTeam')}</Button></div></li>)}</ul></ContentGroup>;
 })}{action.feedback}</div>;
}
