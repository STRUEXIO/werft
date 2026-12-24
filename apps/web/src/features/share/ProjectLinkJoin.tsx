import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { JoinProjectLinkResultDto, PublicProjectLinkDto } from '@werft/contracts';
import { formatDue, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { authClient } from '../../platform/auth.js';
import { AuthLayout, Button, Card, Field, Input, Notice } from '../../ui/ui.js';
import { GuestFrame } from '../../ui/GuestFrame.js';

/**
 * Abnahme 0.58 N01 (ADR 0055): Einstieg über einen Projektlink. Zeigt Projekt, Stufe und Ablauf, fragt einen
 * Anzeigenamen (selbst angegeben) und ggf. das Passwort ab und öffnet dann das Projekt. Danach lädt die Seite neu –
 * Zwischenspeicher, Ausgangskorb und Offline-Daten gehören damit sauber zum neuen Linkgast-Zugang.
 */
export function ProjectLinkJoin({ token }: { token: string }) {
  const q = useQuery({ queryKey: ['plink', token], queryFn: () => api.get<PublicProjectLinkDto>(`/api/pl/${token}`), retry: false, staleTime: 0 });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const open = (projectId: string) => location.assign(`/p/${projectId}`);

  async function join(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<JoinProjectLinkResultDto>(`/api/pl/${token}/join`, { name: name.trim() || '-', ...(q.data?.hasPassword ? { password } : {}) });
      open(r.projectId);
    } catch (err) {
      setError(err as ApiError);
      setBusy(false);
    }
  }

  if (q.isPending) return <AuthLayout title={t('common.loading')}>{t('common.loading')}</AuthLayout>;
  if (q.isError || !q.data) {
    return (
      <AuthLayout title={t('error.notFound')}>
        <Notice kind="error">
          <span data-plink-invalid="">{t('join.invalid')}</span>
        </Notice>
      </AuthLayout>
    );
  }
  const p = q.data;
  const s = p.signedIn;
  return (
    <GuestFrame brand={p.brand} title={p.project} width="max-w-md">
      <h1 className="mb-4 text-xl font-semibold">{t('join.title', { name: p.project })}</h1>
      <Card><div className="space-y-4" data-plink-join="">
        <p className="text-sm">{t('join.access', { what: t(`join.level.${p.access}` as MessageKey) })}</p>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('join.tools', { tools: p.tools.map((x) => t(`tools.${x}` as MessageKey)).join(', ') })}</p>
        {p.expiresOn && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('join.until', { date: formatDue(p.expiresOn) })}</p>}
        {error && <Notice kind="error">{error.message}</Notice>}
        {s?.member && s.projectId ? (
          <Button variant="primary" className="w-full" onClick={() => open(s.projectId!)}>
            {t('join.continue')}
          </Button>
        ) : s && !s.linkGuest ? (
          <>
            <Notice>{t('join.signedInOther', { name: s.name })}</Notice>
            <Button
              variant="secondary"
              className="w-full"
              onClick={() =>
                void authClient
                  .signOut()
                  .catch(() => null)
                  .then(() => location.reload())
              }
            >
              {t('join.signOut')}
            </Button>
          </>
        ) : (
          <form onSubmit={join} className="space-y-4">
            <Field label={t('join.name')} hint={t('join.nameHint')} error={error?.body.fieldErrors?.name?.join(', ')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={40} required autoFocus />
            </Field>
            {p.hasPassword && (
              <Field label={t('join.password')}>
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" required />
              </Field>
            )}
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || (p.hasPassword && !password)} className="w-full">
              {t('join.open')}
            </Button>
            <p className="text-xs text-zinc-500">{t('join.privacy')}</p>
          </form>
        )}
      </div></Card>
    </GuestFrame>
  );
}
