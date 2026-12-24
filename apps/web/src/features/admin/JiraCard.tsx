import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { JiraConfigDto } from '@werft/contracts';
import { formatWhen, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Card, Field, Input, Select } from '../../ui/ui.js';

const KEY = ['admin', 'integrations', 'jira'];

/** F10 (ADR 0293): Jira connection of the instance */
export function JiraCard() {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<JiraConfigDto>('/api/admin/integrations/jira') });
  const d = q.data;
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState<'basic' | 'bearer'>('basic');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (d) {
      setUrl(d.baseUrl ?? '');
      setAuth(d.auth ?? 'basic');
      setEmail(d.email ?? '');
    }
  }, [d]);
  if (!d) return null;
  async function run(fn: () => Promise<JiraConfigDto>, ok: string) {
    setBusy(true);
    try {
      queryClient.setQueryData(KEY, await fn());
      void queryClient.invalidateQueries({ queryKey: ['jira-status'] });
      setToken('');
      toast(ok);
    } catch (x) {
      toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    void run(() => api.put<JiraConfigDto>('/api/admin/integrations/jira', { opId: newOpId(), baseUrl: url.trim(), auth, email: auth === 'basic' ? email.trim() : null, ...(token.trim() ? { token: token.trim() } : {}) }), t('jiraAdm.saved'));
  }
  return (
    <Card>
      <form className="space-y-4" onSubmit={save} data-jira-config={d.configured ? 'on' : 'off'}>
        <div>
          <h2 className="text-lg font-semibold">{t('jiraAdm.title')}</h2>
          <p className="text-sm text-zinc-500">{t('jiraAdm.intro')}</p>
        </div>
        {d.configured && d.setAt && <p className="text-sm" data-jira-state="">{t('jiraAdm.state', { kind: d.kind === 'cloud' ? 'Cloud' : 'Data Center', when: formatWhen(d.setAt) })}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('jiraAdm.url')} hint={t('jiraAdm.urlHint')}><Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required data-jira-url="" /></Field>
          <Field label={t('jiraAdm.auth')}>
            <Select value={auth} onChange={(e) => setAuth(e.target.value === 'bearer' ? 'bearer' : 'basic')} data-jira-auth="">
              <option value="basic">{t('jiraAdm.basic')}</option>
              <option value="bearer">{t('jiraAdm.bearer')}</option>
            </Select>
          </Field>
          {auth === 'basic' && <Field label={t('jiraAdm.email')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required data-jira-email="" /></Field>}
          <Field label={t('jiraAdm.token')} hint={t('jiraAdm.tokenHint')}><Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} required={!d.hasToken} data-jira-token="" /></Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={busy}>{t('jiraAdm.save')}</Button>
          {d.configured && <Button busy={busy} onClick={() => void run(() => api.del<JiraConfigDto>('/api/admin/integrations/jira', { opId: newOpId() }), t('jiraAdm.removed'))}>{t('jiraAdm.remove')}</Button>}
        </div>
      </form>
    </Card>
  );
}
