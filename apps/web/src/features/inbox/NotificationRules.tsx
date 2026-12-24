import '../../i18n/deLazy.js';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NOTIFICATION_KINDS, NOTIFY_EMAIL_MODES, resolveNotifyRules, type NotifyDefaultsDto, type NotifyOverrides, type NotifyPrefsDto, type NotifyRule } from '@werft/contracts';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { t, type MessageKey } from '../../i18n/index.js';
import { Button, Notice, Select } from '../../ui/ui.js';

const adminKey = ['admin', 'notify'] as const;
outbox.register('notify.matrix', {
  done: (e, result) => queryClient.setQueryData(e.url === '/api/admin/notify' ? adminKey : keys.notifyPrefs, result),
  fail: () => { void queryClient.invalidateQueries({ queryKey: keys.notifyPrefs }); void queryClient.invalidateQueries({ queryKey: adminKey }); },
});

export function NotificationDefaults() {
  const q = useQuery({ queryKey: adminKey, queryFn: () => api.get<NotifyDefaultsDto>('/api/admin/notify') });
  if (q.isError) return <Notice kind="error">{q.error.message}</Notice>;
  if (!q.data) return <p>{t('common.loading')}</p>;
  return <div className="sheet-surface space-y-4"><h2 className="text-lg font-semibold">{t('notify.global')}</h2><p className="text-sm text-zinc-500">{t('notify.globalHint')}</p><NotificationRules data={q.data} global /></div>;
}

/** `target` (ADR 0219): Einstellungen einer anderen Person in der Instanzverwaltung – direkt gespeichert, nicht über den Ausgangskorb */
export function NotificationRules({ data, global = false, target }: { data: NotifyDefaultsDto | NotifyPrefsDto; global?: boolean; target?: { url: string; queryKey: readonly unknown[] } }) {
  const personal = 'overrides' in data ? data : null;
  const initial = personal ? personal.overrides : (data as NotifyDefaultsDto).rules;
  const [draft, setDraft] = useState<NotifyOverrides>(initial), [base, setBase] = useState(data.version);
  const [saved, setSaved] = useState(JSON.stringify(initial)), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState(false);
  const dirty = JSON.stringify(draft) !== saved;
  useEffect(() => { if (!dirty) { setDraft(initial); setSaved(JSON.stringify(initial)); setBase(data.version); } }, [data]);
  const defaults = personal ? personal.defaults : (data as NotifyDefaultsDto).rules;
  const effective = resolveNotifyRules(defaults, draft);
  async function save() {
    setBusy(true); setMessage('');
    try {
      const opId = newOpId();
      const body = { opId, expectedVersion: base, patch: global ? { rules: effective } : { overrides: draft } };
      const result = target
        ? await api.patch<NotifyPrefsDto>(target.url, body)
        : await outbox.enqueue<NotifyDefaultsDto | NotifyPrefsDto>({ opId, kind: 'notify.matrix', projectId: '', method: 'PATCH', url: global ? '/api/admin/notify' : '/api/me/notify', body });
      if (target) queryClient.setQueryData(target.queryKey, result);
      setBase(result.version); setSaved(JSON.stringify(draft)); setError(false); setMessage(t('admin.saved'));
    } catch (e) {
      setError(true);
      if (e instanceof ApiError && e.code === 'version_conflict') { setBase((e.body.current as NotifyDefaultsDto).version); setMessage(t('ws.conflict')); }
      else setMessage((e as Error).message);
    } finally { setBusy(false); }
  }
  return <form className="space-y-4" data-notify-rules={global ? 'global' : target ? 'admin' : 'personal'} onSubmit={e => { e.preventDefault(); void save(); }}>
    {!global && !target && <p className="text-sm text-zinc-500">{t('notify.personalHint')}</p>}
    <p className="text-xs text-zinc-500">{t('notify.scopeHint')}</p>
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      {NOTIFICATION_KINDS.map(kind => <div key={kind} className="min-w-0 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-notify-kind={kind}>
        <h3 className="mb-2 text-sm font-semibold">{t(`notify.kind.${kind}` as MessageKey)}</h3>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          {(['inbox', 'email', 'push'] as const).map(channel => {
            const chosen = draft[kind]?.[channel];
            const actual = effective[kind][channel];
            return <label key={channel} className={`min-w-0 space-y-1 text-sm ${channel === 'email' ? 'sm:col-span-2 order-last' : ''}`}>
              <span className="block">{t(`notify.channel.${channel}` as MessageKey)}</span>
              <Select className="w-full min-w-0" aria-label={`${t(`notify.kind.${kind}` as MessageKey)}: ${t(`notify.channel.${channel}` as MessageKey)}`} value={chosen === undefined ? 'inherit' : String(chosen)} onChange={e => {
                const value = e.target.value, row = { ...draft[kind] };
                if (value === 'inherit') delete row[channel];
                else if (channel === 'email') row.email = value as NotifyRule['email'];
                else row[channel] = value === 'true';
                const next = { ...draft }; if (Object.keys(row).length) next[kind] = row; else delete next[kind]; setDraft(next); setMessage('');
              }}>
                {!global && <option value="inherit">{t('notify.inherit')}</option>}
                {channel === 'email' ? NOTIFY_EMAIL_MODES.map(mode => <option key={mode} value={mode}>{t(`notify.email.${mode}` as MessageKey)}</option>) : <><option value="true">{t('notify.on')}</option><option value="false">{t('notify.off')}</option></>}
              </Select>
              {!global && chosen === undefined && <span className="block text-xs text-zinc-500">{t('notify.effective', { value: channel === 'email' ? t(`notify.email.${actual}` as MessageKey) : t(actual ? 'notify.on' : 'notify.off') })}</span>}
            </label>;
          })}
        </div>
      </div>)}
    </fieldset>
    <div className="sticky bottom-0 flex flex-wrap gap-2 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
      <Button type="submit" variant="primary" busy={busy} disabled={!dirty}>{t('common.save')}</Button>
      <Button type="button" disabled={!dirty || busy} onClick={() => { setDraft(initial); setSaved(JSON.stringify(initial)); setBase(data.version); setMessage(''); }}>{t('notify.discard')}</Button>
      {!global && <Button type="button" disabled={busy || !Object.keys(draft).length} onClick={() => setDraft({})}>{t('notify.reset')}</Button>}
    </div>
    {message && <Notice kind={error ? 'error' : 'success'}>{message}</Notice>}
  </form>;
}
