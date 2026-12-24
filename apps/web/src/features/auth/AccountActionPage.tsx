import '../../i18n/deLazy.js';
import { useState } from 'react';
import { authClient } from '../../platform/auth.js';
import { api, newOpId } from '../../platform/api.js';
import { queryClient, keys } from '../../platform/queries.js';
import { t } from '../../i18n/index.js';
import { AuthLayout, Button, Field, Input, Notice } from '../../ui/ui.js';
export default function AccountActionPage({ mode, token }: { mode: 'password' | 'email'; token?: string }) {
 const [password, setPassword] = useState(''), [repeat, setRepeat] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState(false), [error, setError] = useState('');
 const [opId] = useState(newOpId);
 async function submit() {
   if (!token || busy) return;
   if (mode === 'password' && password !== repeat) { setError(t('admin.passwordMismatch')); return; }
   setBusy(true); setError('');
   try {
     // Zugangstoken und Passwort bleiben im Arbeitsspeicher, niemals in Entwürfen oder Ausgangskorb.
     if (mode === 'password') { const r = await authClient.resetPassword({ token, newPassword: password }); if (r.error) throw new Error(t('admin.accountLinkInvalid')); }
     else await api.post('/api/account/confirm-email', { token, opId });
     setDone(true); setPassword(''); setRepeat(''); void queryClient.invalidateQueries({ queryKey: keys.me });
   } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
 }
 return <AuthLayout title={t(mode === 'password' ? 'admin.resetTitle' : 'admin.confirmEmailTitle')}>
   {done ? <div className="space-y-4"><Notice kind="success">{t(mode === 'password' ? 'admin.passwordChanged' : 'admin.emailChanged')}</Notice><a className="inline-flex min-h-11 items-center underline" href="/anmelden">{t('admin.backToLogin')}</a></div> : !token ? <Notice kind="error">{t('admin.accountLinkInvalid')}</Notice> : <form className="space-y-4" onSubmit={e => { e.preventDefault(); void submit(); }}>
     <p className="text-sm text-zinc-500">{t(mode === 'password' ? 'admin.resetHint' : 'admin.confirmEmailHint')}</p>
     {mode === 'password' && <><Field label={t('admin.newPassword')}><Input type="password" autoComplete="new-password" required minLength={10} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /></Field><Field label={t('admin.repeatPassword')}><Input type="password" autoComplete="new-password" required minLength={10} maxLength={128} value={repeat} onChange={e => setRepeat(e.target.value)} /></Field></>}
     {error && <Notice kind="error">{error}</Notice>}
     <Button variant="primary" type="submit" busy={busy}>{t(mode === 'password' ? 'admin.resetTitle' : 'admin.confirmEmailTitle')}</Button>
   </form>}
 </AuthLayout>;
}
