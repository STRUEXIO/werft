import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { t } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { AuthLayout, Button, Field, Input, Notice } from '../../ui/ui.js';

export function SetupPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ key: '', workspaceName: '', name: '', email: '', password: '' });
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const fe = (k: string) => error?.body.fieldErrors?.[k]?.join(', ');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/setup', form);
      await queryClient.invalidateQueries({ queryKey: keys.config });
      await queryClient.invalidateQueries({ queryKey: keys.me });
      await navigate({ to: '/' });
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t('setup.title')}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('setup.intro')}</p>
        {error && !error.body.fieldErrors && <Notice kind="error">{error.message}</Notice>}
        <Field label={t('setup.key')} error={fe('key')}>
          <Input value={form.key} onChange={set('key')} autoComplete="off" required />
        </Field>
        <Field label={t('setup.workspace')} error={fe('workspaceName')}>
          <Input value={form.workspaceName} onChange={set('workspaceName')} placeholder="Beispiel Landesverband" required />
        </Field>
        <Field label={t('common.name')} error={fe('name')}>
          <Input value={form.name} onChange={set('name')} autoComplete="name" required />
        </Field>
        <Field label={t('common.email')} error={fe('email')}>
          <Input type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
        </Field>
        <Field label={t('common.password')} hint={t('invite.passwordHint')} error={fe('password')}>
          <Input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={10} required />
        </Field>
        <Button type="submit" variant="primary" busy={busy} className="w-full">
          {t('setup.submit')}
        </Button>
      </form>
    </AuthLayout>
  );
}
