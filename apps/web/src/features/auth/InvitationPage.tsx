import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { InvitationPreviewDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { keys, queryClient, useMe } from '../../platform/queries.js';
import { AuthLayout, Button, Field, Input, Notice } from '../../ui/ui.js';

export function InvitationPage({ token }: { token: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const preview = useQuery({ queryKey: ['invitation', token], queryFn: () => api.get<InvitationPreviewDto>(`/api/invitations/${token}`), retry: false });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function accept(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ workspaceId: string }>(`/api/invitations/${token}/accept`, me.data ? {} : { name, password });
      await queryClient.invalidateQueries({ queryKey: keys.me });
      await navigate({ to: '/', search: { w: r.workspaceId } });
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  if (preview.isPending || me.isPending) return <AuthLayout title={t('common.loading')}>{t('common.loading')}</AuthLayout>;
  if (preview.isError || !preview.data) {
    return (
      <AuthLayout title={t('error.notFound')}>
        <Notice kind="error">{t('invite.invalid')}</Notice>
      </AuthLayout>
    );
  }
  const p = preview.data;
  const wrongAccount = me.data && me.data.user.email.toLowerCase() !== p.email;

  return (
    <AuthLayout title={t('invite.title', { workspace: p.workspaceName })}>
      <div className="space-y-4">
        {p.invitedByName && <p className="text-sm">{t('invite.by', { name: p.invitedByName })}</p>}
        {p.guestProjects && p.guestProjects.length > 0 && <p className="text-sm">{t('invite.asGuest', { projects: p.guestProjects.join(', ') })}</p>}
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('invite.for', { email: p.email })}</p>
        {error && <Notice kind="error">{error.message}</Notice>}
        {me.data ? (
          wrongAccount ? (
            <Notice kind="error">{t('invite.wrongAccount', { email: me.data.user.email })}</Notice>
          ) : (
            <Button variant="primary" className="w-full" busy={busy} onClick={() => void accept()}>
              {t('invite.accept')}
            </Button>
          )
        ) : p.accountExists ? (
          <>
            <Notice>{t('invite.loginFirst')}</Notice>
            <Link to="/anmelden" search={{ redirect: `/einladung/${token}` }} className="block">
              <Button variant="primary" className="w-full">
                {t('login.title')}
              </Button>
            </Link>
          </>
        ) : (
          <form onSubmit={accept} className="space-y-4">
            <Field label={t('common.name')} error={error?.body.fieldErrors?.name?.join(', ')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
            </Field>
            <Field label={t('common.password')} hint={t('invite.passwordHint')} error={error?.body.fieldErrors?.password?.join(', ')}>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required />
            </Field>
            <Button type="submit" variant="primary" busy={busy} className="w-full">
              {t('invite.createAccount')}
            </Button>
          </form>
        )}
      </div>
    </AuthLayout>
  );
}
