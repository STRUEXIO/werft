import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Link2 } from 'lucide-react';
import type { ContactDto, GuestsDto, InviteGuestResultDto } from '@werft/contracts';
import type { GuestAccess } from '@werft/domain';
import { formatDate, t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { copyText } from '../../platform/clipboard.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';

/**
 * Gastzugang direkt am Kontakt (Dienstleister, Externe): die E-Mail des Kontakts ist vorbelegt, Vorgabe „nur was
 * zugewiesen ist“, Kommentieren, befristet. Verknüpft über die E-Mail – keine eigene Kontoart. Nur für die Leitung
 * (die Gästeliste des Projekts sieht nur sie). Klein starten: ohne Zugang nur ein leiser Knopf.
 */
const key = (pid: string) => ['p', pid, 'guests'] as const;
const in30 = () => new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

export function ContactAccess({ pid, contact: c }: { pid: string; contact: ContactDto }) {
  const q = useQuery({ queryKey: key(pid), queryFn: () => api.get<GuestsDto>(`/api/projects/${pid}/guests`), retry: false, staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<GuestAccess>('comment');
  const [whole, setWhole] = useState(false);
  const [until, setUntil] = useState(in30);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  if (!c.email || !q.data) return null;
  const mail = c.email.trim().toLowerCase();
  const guest = q.data.guests.find((g) => g.email.toLowerCase() === mail);
  const inv = guest ? undefined : q.data.invitations.find((i) => i.email.toLowerCase() === mail);
  const held = guest || inv ? undefined : q.data.held.find((h) => h.email.toLowerCase() === mail);
  const scope = (x: { wholeProject: boolean; onlyAssigned: boolean }) => t(x.wholeProject && !x.onlyAssigned ? 'access.whole' : 'access.assigned');
  const untilText = (d: string | null) => (d ? t('access.until', { day: formatDate(d) }) : t('access.open'));

  async function give(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<InviteGuestResultDto>(`/api/projects/${pid}/guests`, { opId: newOpId(), email: c.email, access, wholeProject: true, onlyAssigned: !whole, taskIds: [], until: until || null });
      setLink(r.acceptUrl ?? null);
      toast(r.guest ? t('access.added', { name: c.name }) : t('access.invited', { name: c.name }), { kind: 'success' });
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: key(pid) });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  if (!guest && !inv && !held && !open && !link)
    return (
      <Button variant="ghost" className="text-zinc-500" onClick={() => setOpen(true)} data-contact-access-open="">
        <KeyRound className="size-4" aria-hidden /> {t('access.give')}
      </Button>
    );
  return (
    <DetailSection id={`contact-${c.id}-access`} title={t('access.title')} icon={KeyRound} data-contact-access="" data-detail-section="zugang">
      {guest ? (
        <p className="text-sm" data-contact-access-state="guest">
          {t('access.has', { level: t(`guests.access.${guest.access}`), scope: scope(guest), until: untilText(guest.until) })}
        </p>
      ) : inv ? (
        <p className="text-sm" data-contact-access-state="invited">
          {t('access.pending', { level: t(`guests.access.${inv.access}`), scope: scope(inv), until: untilText(inv.until) })}
        </p>
      ) : held ? (
        <p className="text-sm text-amber-800 dark:text-amber-300" data-contact-access-state="held">
          {t('access.held')}
        </p>
      ) : null}
      {link && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 p-2 text-sm dark:bg-zinc-900">
          <span className="min-w-0 flex-1">{t('access.linkHint')}</span>
          <Button variant="ghost" onClick={() => void copyText(link).then((ok) => toast(ok ? t('access.copied') : link))} data-contact-access-link="">
            <Link2 className="size-4" aria-hidden /> {t('access.copy')}
          </Button>
        </div>
      )}
      {(guest || inv || held) && <p className="text-xs text-zinc-500">{t('access.manage')}</p>}
      {open && !guest && !inv && (
        <form className="space-y-3" onSubmit={(e) => void give(e)} data-contact-access-form="">
          <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('access.intro', { email: c.email })}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('guests.access')}>
              <Select value={access} onChange={(e) => setAccess(e.target.value as GuestAccess)} data-contact-access-level="">
                {(['view', 'comment', 'execute', 'edit'] as const).map((a) => (
                  <option key={a} value={a}>
                    {t(`guests.access.${a}`)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('access.untilLabel')}>
              <Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} data-contact-access-until="" />
            </Field>
          </div>
          <fieldset className="space-y-1 text-sm">
            <label className="flex min-h-9 items-center gap-2">
              <input type="radio" name={`scope-${c.id}`} checked={!whole} onChange={() => setWhole(false)} /> {t('access.assignedLong')}
            </label>
            <label className="flex min-h-9 items-center gap-2">
              <input type="radio" name={`scope-${c.id}`} checked={whole} onChange={() => setWhole(true)} data-contact-access-whole="" /> {t('access.wholeLong')}
            </label>
          </fieldset>
          <p className="text-xs text-zinc-500">{t('access.private')}</p>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" busy={busy} data-contact-access-give="">
              {t('access.submit')}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      )}
    </DetailSection>
  );
}
