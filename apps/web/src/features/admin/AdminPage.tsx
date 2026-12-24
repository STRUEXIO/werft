import { WorkspaceMark } from '../workspace/WorkspaceMark.js';
import { WorkspaceSymbol } from '../../ui/WorkspaceSymbol.js';
import '../../i18n/deLazy.js';
import { Link } from '@tanstack/react-router';
import { BrandEditor } from './BrandEditor.js';
import { InstancePanel, UsersPanel } from './InstancePanel.js';
import { NotificationDefaults } from '../inbox/NotificationRules.js';
import { SettingsNav } from './SettingsNav.js';
import { AuditPanel } from './AuditPanel.js';
import { PolicyEditor, WorkspaceConsole } from './Policies.js';
import { MonitoringCard } from './MonitoringCard.js';
import { DetailDefaultCard } from './DetailDefaultCard.js';
import { LinkLookupCard } from './LinkLookupCard.js';
import { BlueprintIndustriesCard } from './BlueprintIndustriesCard.js';
import { AssistantCard } from './AssistantCard.js';
import { NetworkCard } from './NetworkCard.js';
import { MicrosoftCard } from './MicrosoftCard.js';
import { DrivesCard } from './DrivesCard.js';
import { JiraCard } from './JiraCard.js';
import { AiCard } from './AiCard.js';
import { IdentityProviders } from './IdentityProviders.js';
import { ExternalAccess } from './ExternalAccess.js';
import { OperationsPanel, RuntimeVersionCard } from './OperationsPanel.js';
import { BackupCard, CommentTaskDefault, GeneralFacts, ShareDefaults, StoragePanel } from './AdminLimits.js';
import { Bell, Activity, HardDrive, Mail, Palette, Send, Settings2, ShieldCheck, ScrollText, Users, Plug } from 'lucide-react';
import { DeliveriesPanel } from './DeliveriesPanel.js';
import { useState } from 'react';
import { CreateWorkspaceForm } from '../workspace/CreateWorkspaceForm.js';
import { t } from '../../i18n/index.js';
import { useAdminWorkspaces, useMe } from '../../platform/queries.js';
import { Card, Notice } from '../../ui/ui.js';

export function AdminPage() {
  const me = useMe();
  const full = !!me.data?.user.isInstanceAdmin;
  const scopes = me.data?.user.adminScopes ?? [];
  // ADR 0282: delegated administration sees only its parts
  const allowed = (key: string) => full || (key === 'users' && scopes.includes('users')) || ((key === 'audit' || key === 'deliveries') && scopes.includes('audit')) || (key === 'workspaces' && scopes.includes('workspaces'));
  const [picked, setTab] = useState<string | null>(null);
  const tab = picked ?? (full ? 'instance' : (['workspaces', 'users', 'audit'].find(allowed) ?? 'instance'));
  if (!full && !scopes.length) return <Notice kind="error">{t('error.notFound')}</Notice>;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('shell.admin')}</h1>
        <p className="mt-2 text-sm text-zinc-500">{t('admin.structureHint')}</p>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
        <SettingsNav
          value={tab}
          onChange={setTab}
          items={[
            // 0.154 (ADR 0156): Allgemeines; Gestaltung; Arbeitsgruppen und Teams; Personen und Zugänge; Dateien und Speicher; E-Mail; Externe Zugriffe; Betrieb
            ['instance', t('anav.general'), <Settings2 key="i" className="size-4" aria-hidden />, t('anav.generalHint')],
            ['appearance', t('admin.appearance'), <Palette key="a" className="size-4" aria-hidden />, t('anav.appearanceHint')],
            ['workspaces', t('anav.workspaces'), <WorkspaceSymbol key="w" />, t('anav.workspacesHint')],
            ['users', t('anav.users'), <Users key="u" className="size-4" aria-hidden />, t('anav.usersHint')],
            ['identity', t('identity.title'), <ShieldCheck key="id" className="size-4" aria-hidden />, t('identity.navHint')],
            ['files', t('anav.files'), <HardDrive key="f" className="size-4" aria-hidden />, t('anav.filesHint')],
            ['notify', t('inbox.title'), <Bell key="n" className="size-4" aria-hidden />, t('notify.global')],
            ['mail', t('admin.mail'), <Mail key="m" className="size-4" aria-hidden />, t('anav.mailHint')],
            ['integrations', t('anav.integrations'), <Plug key="in" className="size-4" aria-hidden />, t('anav.integrationsHint')],
            ['external', t('admin.external'), <ShieldCheck key="e" className="size-4" aria-hidden />, t('anav.externalHint')],
            ['audit', t('audit.title'), <ScrollText key="au" className="size-4" aria-hidden />, t('audit.navHint')],
            ['deliveries', t('delivery.title'), <Send key="dl" className="size-4" aria-hidden />, t('delivery.navHint')],
            ['policies', t('policy.title'), <ShieldCheck key="p" className="size-4" aria-hidden />, t('policy.navHint')],
            ['operations', t('anav.operations'), <Activity key="o" className="size-4" aria-hidden />, t('anav.operationsHint')],
          ].filter(([key]) => allowed(key as string)) as [string, string, React.ReactNode, string][]}
        />
        <div className="min-w-0">
          {tab === 'instance' && (
            <div className="space-y-6">
              <InstancePanel />
              <CommentTaskDefault />
              {full && <BlueprintIndustriesCard />}
              <GeneralFacts />
            </div>
          )}
          {tab === 'files' && <StoragePanel />}
          {tab === 'appearance' && (
            <div className="space-y-6">
              <BrandEditor url="/api/appearance/instance/instance" />
              {full && <DetailDefaultCard />}
            </div>
          )}
          {tab === 'workspaces' && <AdminWorkspaces />}
          {tab === 'users' && <UsersPanel />}
          {tab === 'identity' && <IdentityProviders />}
          {tab === 'notify' && <NotificationDefaults />}
          {tab === 'mail' && <InstancePanel mail />}
          {tab === 'integrations' && <div className="space-y-6"><DrivesCard /><MicrosoftCard /><MicrosoftCard provider="google" /><JiraCard /><AiCard />{full && <AssistantCard />}</div>}
          {tab === 'external' && (
            <div className="space-y-6">
              <ShareDefaults />
              <ExternalAccess />
              {full && <LinkLookupCard />}
            </div>
          )}
          {tab === 'audit' && <AuditPanel base="/api/admin/audit" retention={full} />}
          {tab === 'deliveries' && <DeliveriesPanel base="/api/admin/deliveries" settings={full} />}
          {tab === 'policies' && full && <PolicyEditor url="/api/admin/policies" title={t('policy.instanceTitle')} intro={t('policy.instanceIntro')} />}
          {tab === 'operations' && (
            <div className="space-y-6">
              <RuntimeVersionCard />
              <OperationsPanel />
              <MonitoringCard />
              <NetworkCard />
              <BackupCard />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
function AdminWorkspaces() {
  const me = useMe();
  const full = !!me.data?.user.isInstanceAdmin;
  const all = useAdminWorkspaces(full);
  return (
    <div className="space-y-6">
      {full && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('admin.intro')}</p>}
      {full && (
        <Card>
          <h2 className="mb-4 text-lg font-semibold">{t('admin.newWorkspace')}</h2>
          <CreateWorkspaceForm />
        </Card>
      )}
      <WorkspaceConsole />
      {full && !!all.data?.items.some((w) => me.data?.workspaces.some((own) => own.id === w.id && own.role === 'admin')) && (
        <Card className="space-y-2">
          <h2 className="text-lg font-semibold">{t('admin.all')}</h2>
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {all.data?.items.filter((w) => me.data?.workspaces.some((own) => own.id === w.id && own.role === 'admin')).map((w) => (
              <li key={w.id} className="flex items-center justify-between py-2">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  {me.data?.workspaces.some(own => own.id === w.id) ? <WorkspaceMark workspaceId={w.id} size="size-6" /> : <WorkspaceSymbol />}
                  {w.name}
                  <Link className="ml-3 inline-flex min-h-11 items-center text-sm underline" to="/w/$workspaceId/einstellungen" params={{ workspaceId: w.id }}>
                    {t('ws.settings')}
                  </Link>
                </span>
                <code className="text-xs text-zinc-500">{w.slug}</code>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
