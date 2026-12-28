import { Copy, Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { InvitationDto } from '@werft/contracts';
import { keys, queryClient, useConfig } from '../../platform/queries.js';
import { api, newOpId } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { t } from '../../i18n/index.js';
import { Button, Field, Select, Input, Notice } from '../../ui/ui.js';

export function InvitationForm({ workspaceId, projectId }: { workspaceId: string; projectId?: string }) {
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
      const r = await api.post<{ invitation: InvitationDto; acceptUrl?: string }>(`/api/workspaces/${workspaceId}/invitations`, { opId: newOpId(), email, projectId, role: projectId ? 'member' : role, sendEmail: false });
      setLink(r.acceptUrl ?? null);
      setCreated(r.invitation); setSendOp(newOpId());
      setEmail('');
      if (projectId) void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'pending-members'] });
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
      // The invitation token remains exclusively in memory, never in the permanent starting basket.
      await api.post('/api/workspaces/' + workspaceId + '/invitations/' + created.id + '/send', { opId: sendOp, token: new URL(link).pathname.split('/').at(-1) });
      setQueued(true);
    } catch (err) { setError((err as Error).message); }
    finally { setSending(false); }
  }

  return <>
      <form onSubmit={invite} className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <Field label={t('common.email')}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
        </div>
        {!projectId && <Select aria-label={t('ws.inviteRole')} value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
          <option value="member">{t('ws.role.member')}</option>
          <option value="admin">{t('ws.role.admin')}</option>
        </Select>}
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
  </>;
}
