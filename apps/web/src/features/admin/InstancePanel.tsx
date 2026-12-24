import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminUserDto, ImapVerifyDto, InstanceDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { Button, Card, Field, Input, Notice, Select } from '../../ui/ui.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { useSettingsSave } from './forms.js';
import { UserAdminButton } from './UserAdmin.js';

export function InstancePanel({ mail = false }: { mail?: boolean }) {
  const q = useQuery({ queryKey: ['admin', 'instance'], queryFn: () => api.get<InstanceDto>('/api/admin/settings') });
  if (q.error) return <Notice kind="error">{q.error.message}</Notice>;
  if (!q.data) return <ViewSkeleton kind="cards" />;
  return mail ? <div className="space-y-6"><InstanceForm key="mail" data={q.data} mail /><ImapForm data={q.data} /></div> : <InstanceForm key="general" data={q.data} mail={false} />;
}
function InstanceForm({ data, mail }: { data: InstanceDto; mail: boolean }) {
  const [name, setName] = useState(data.name),
    [smtp, setSmtp] = useState(data.smtp),
    [password, setPassword] = useState(''),
    [clearPassword, setClearPassword] = useState(false);
  const form = useSettingsSave('/api/admin/settings', data.version, mail);
  const [testing, setTesting] = useState(false),
    [testMessage, setTestMessage] = useState('');
  async function verify() {
    setTesting(true);
    setTestMessage('');
    try {
      await api.post('/api/admin/smtp/verify');
      setTestMessage(t('admin.smtpVerified'));
    } catch (err) {
      setTestMessage((err as Error).message);
    } finally {
      setTesting(false);
    }
  }
  return (
    <Card>
      <form
        className="max-w-xl space-y-6"
        {...(mail ? { 'data-smtp-form': '' } : {})}
        onSubmit={(e) => {
          e.preventDefault();
          const { hasPassword: _p, source: _s, ...fields } = smtp;
          void form
            .save<InstanceDto>(mail ? { patch: { smtp: { ...fields, ...(password || clearPassword ? { password } : {}) } } } : { patch: { name } })
            .then((r) => {
              if (r) {
                setPassword('');
                setClearPassword(false);
                setSmtp((current) => ({ ...current, hasPassword: r.smtp.hasPassword, source: r.smtp.source }));
              }
            });
        }}
      >
        <h2 className="text-lg font-semibold">{t(mail ? 'admin.smtpTitle' : 'admin.instance')}</h2>
        {mail ? (
          <>
            <p className="text-sm text-zinc-500">{t('admin.smtpHint')}</p>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={smtp.enabled} onChange={(e) => setSmtp({ ...smtp, enabled: e.target.checked })} />
              {t('admin.smtpEnabled')}
            </label>
            <fieldset disabled={!smtp.enabled} className="space-y-4 disabled:opacity-50">
              <Field label={t('admin.smtpHost')}>
                <Input value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} required={smtp.enabled} maxLength={253} />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label={t('admin.smtpPort')}>
                  <Input type="number" min={1} max={65535} value={smtp.port} onChange={(e) => setSmtp({ ...smtp, port: Number(e.target.value) })} />
                </Field>
                <Field label={t('admin.smtpSecurity')}>
                  <Select className="w-full" value={smtp.security} onChange={(e) => setSmtp({ ...smtp, security: e.target.value as 'tls' | 'starttls' })}>
                    <option value="starttls">STARTTLS</option>
                    <option value="tls">TLS</option>
                  </Select>
                </Field>
              </div>
              <Field label={t('admin.smtpUser')}>
                <Input value={smtp.user} onChange={(e) => setSmtp({ ...smtp, user: e.target.value })} autoComplete="off" />
              </Field>
              <Field label={t('admin.smtpPassword')} hint={t(smtp.hasPassword ? 'admin.passwordKeep' : 'admin.passwordNone')}>
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              </Field>
              {smtp.hasPassword && (
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={clearPassword}
                    onChange={(e) => {
                      setClearPassword(e.target.checked);
                      if (e.target.checked) setPassword('');
                    }}
                  />
                  {t('admin.passwordClear')}
                </label>
              )}
              <Field label={t('admin.smtpFrom')}>
                <Input type="email" value={smtp.from} required={smtp.enabled} onChange={(e) => setSmtp({ ...smtp, from: e.target.value })} />
              </Field>
            </fieldset>
          </>
        ) : (
          <Field label={t('admin.instanceName')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          </Field>
        )}
        {form.feedback}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={form.busy}>
            {t('common.save')}
          </Button>
          {mail && (
            <Button type="button" busy={testing} disabled={form.busy} onClick={() => void verify()}>
              {t('admin.smtpVerify')}
            </Button>
          )}
        </div>
        {testMessage && <Notice>{testMessage}</Notice>}
      </form>
    </Card>
  );
}

export function UsersPanel() {
  const q = useQuery({ queryKey: ['admin', 'users'], queryFn: () => api.get<{ items: AdminUserDto[] }>('/api/admin/users') });
  const [search, setSearch] = useState('');
  if (q.error) return <Notice kind="error">{q.error.message}</Notice>;
  return (
    <Card>
      <h2 className="text-lg font-semibold">{t('admin.users')}</h2>
      <p className="my-3 text-sm text-zinc-500">{t('admin.usersHint')}</p>
      <Input aria-label={t('shell.search')} placeholder={t('shell.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <ul className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-700">
        {q.data?.items
          .filter((u) => `${u.name} ${u.email}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
          .map((user) => (
            <UserRow key={user.id} user={user} />
          ))}
      </ul>
    </Card>
  );
}
function UserRow({ user }: { user: AdminUserDto }) {
 return <li className="flex flex-wrap items-center gap-3 py-4"><div className="min-w-0 flex-1"><p className="break-words font-medium">{user.name}</p><p className="break-all text-sm text-zinc-500">{user.email}</p>{user.isInstanceAdmin && <p className="mt-1 text-xs text-zinc-500">{t('admin.instanceAdmin')}</p>}</div><UserAdminButton user={user} /></li>;
}

/** ADR 0221: Mail-Eingang (IMAP) – Projekteingang und Antworten per Mail, ohne Serverkonfiguration einstellbar */
function ImapForm({ data }: { data: InstanceDto }) {
  const [imap, setImap] = useState(data.imap),
    [password, setPassword] = useState(''),
    [clearPassword, setClearPassword] = useState(false),
    [testing, setTesting] = useState(false),
    [testMessage, setTestMessage] = useState<{ error: boolean; text: string } | null>(null);
  const form = useSettingsSave('/api/admin/settings', data.version, true);
  async function verify() {
    setTesting(true);
    setTestMessage(null);
    try {
      // ADR 0222: mit den Angaben im Formular prüfen (ohne neues Passwort: das gespeicherte) – auch vor dem Speichern
      const { hasPassword: _p, source: _s, ...fields } = imap;
      const r = await api.post<ImapVerifyDto>('/api/admin/imap/verify', { imap: { ...fields, enabled: true, ...(password && !clearPassword ? { password } : {}) } });
      setTestMessage(r.ok ? { error: false, text: t('admin.imapVerified', { messages: r.messages ?? 0, unseen: r.unseen ?? 0 }) } : { error: true, text: `${t(`admin.imapStep.${r.step ?? 'connect'}` as MessageKey)}: ${r.message ?? ''}${r.code ? ` (${r.code})` : ''}` });
    } catch (err) {
      setTestMessage({ error: true, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  }
  return (
    <Card>
      <form
        className="max-w-xl space-y-6"
        data-imap-form=""
        onSubmit={(e) => {
          e.preventDefault();
          const { hasPassword: _p, source: _s, ...fields } = imap;
          void form.save<InstanceDto>({ patch: { imap: { ...fields, ...(password || clearPassword ? { password } : {}) } } }).then((r) => {
            if (r) {
              setPassword('');
              setClearPassword(false);
              setImap((current) => ({ ...current, hasPassword: r.imap.hasPassword, source: r.imap.source }));
            }
          });
        }}
      >
        <h2 className="text-lg font-semibold">{t('admin.imap')}</h2>
        <p className="text-sm text-zinc-500">{t('admin.imapHint')}</p>
        {imap.source === 'environment' && imap.enabled && <Notice>{t('admin.imapEnvironment')}</Notice>}
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={imap.enabled} onChange={(e) => setImap({ ...imap, enabled: e.target.checked })} />
          {t('admin.imapEnabled')}
        </label>
        <fieldset disabled={!imap.enabled} className="space-y-4 disabled:opacity-50">
          <Field label={t('admin.imapAddress')} hint={t('admin.imapAddressHint')}>
            <Input type="email" value={imap.address} required={imap.enabled} onChange={(e) => setImap({ ...imap, address: e.target.value })} />
          </Field>
          <Field label={t('admin.imapHost')}>
            <Input value={imap.host} onChange={(e) => setImap({ ...imap, host: e.target.value })} required={imap.enabled} maxLength={253} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label={t('admin.imapPort')}>
              <Input type="number" min={1} max={65535} value={imap.port} onChange={(e) => setImap({ ...imap, port: Number(e.target.value) })} />
            </Field>
            <Field label={t('admin.imapSecurity')}>
              <Select className="w-full" value={imap.security} onChange={(e) => { const security = e.target.value as 'tls' | 'starttls'; setImap({ ...imap, security, port: imap.port === 993 && security === 'starttls' ? 143 : imap.port === 143 && security === 'tls' ? 993 : imap.port }); }}>
                <option value="tls">TLS</option>
                <option value="starttls">STARTTLS</option>
              </Select>
            </Field>
          </div>
          <Field label={t('admin.imapUser')}>
            <Input value={imap.user} required={imap.enabled} onChange={(e) => setImap({ ...imap, user: e.target.value })} autoComplete="off" />
          </Field>
          <Field label={t('admin.imapPassword')} hint={t(imap.hasPassword ? 'admin.passwordKeep' : 'admin.passwordNone')}>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          {imap.hasPassword && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={clearPassword} onChange={(e) => { setClearPassword(e.target.checked); if (e.target.checked) setPassword(''); }} />
              {t('admin.passwordClear')}
            </label>
          )}
          <label className="flex min-h-11 items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={!!imap.allowSelfSigned} onChange={(e) => setImap({ ...imap, allowSelfSigned: e.target.checked })} />
            <span>{t('admin.imapSelfSigned')}<span className="block text-xs text-zinc-500">{t('admin.imapSelfSignedHint')}</span></span>
          </label>
          <Field label={t('admin.imapMailbox')}>
            <Input value={imap.mailbox} required={imap.enabled} onChange={(e) => setImap({ ...imap, mailbox: e.target.value })} maxLength={200} />
          </Field>
        </fieldset>
        {form.feedback}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={form.busy}>{t('common.save')}</Button>
          <Button type="button" busy={testing} disabled={form.busy} onClick={() => void verify()}>{t('admin.imapVerify')}</Button>
        </div>
        {testMessage && <Notice kind={testMessage.error ? 'error' : 'success'}>{testMessage.text}</Notice>}
      </form>
    </Card>
  );
}
