import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ContactDto, EventListDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Select } from '../../ui/ui.js';
import { usePeopleAccess } from './PeopleView.js';

/**
 * „Anmeldung übernehmen“ (ADR 0080): Termin wählen, Kontakt aus dem Absender anlegen oder einen vorhandenen nehmen.
 * Gleiche Adresse wird nur genannt – zusammengeführt wird nichts.
 */
export function RegisterFromIntake({ pid, itemId, onDone }: { pid: string; itemId: string; onDone: () => void }) {
  const access = usePeopleAccess(pid);
  const events = useQuery({ queryKey: ['p', pid, 'events', 'list'], queryFn: () => api.get<EventListDto>(`/api/projects/${pid}/events`) });
  const contacts = useQuery({ queryKey: ['p', pid, 'people', 'list', ''], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${pid}/people`), enabled: !!access.data?.allowed });
  const [eventId, setEventId] = useState('');
  const [contactId, setContactId] = useState('');
  const [busy, setBusy] = useState(false);
  if (access.data && !access.data.allowed) return <p className="text-xs text-zinc-500">{t('reg.locked')}</p>;
  const open = (events.data?.items ?? []).filter((e) => e.state === 'scheduled');
  async function submit() {
    setBusy(true);
    try {
      const r = await api.post<{ contact: ContactDto; similar: { name: string }[] }>(`/api/intake/${itemId}/registration`, { opId: newOpId(), eventId, registrationId: newUuid(), ...(contactId ? { contactId } : {}) });
      toast(t('reg.taken', { name: r.contact.name }), { kind: 'success' });
      if (r.similar.length) toast(t('people.similar', { names: r.similar.map((x) => x.name).join(', ') }));
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'people'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'events'] });
      onDone();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2" data-intake-register-form="">
      <p className="text-xs text-zinc-500">{t('reg.takeHint')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-40 flex-1 space-y-1 text-xs">
          <span className="block font-medium">{t('reg.event')}</span>
          <Select value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">{t('reg.pickEvent')}</option>
            {open.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
                {e.startDay ? ` (${e.startDay.split('-').reverse().join('.')})` : ''}
              </option>
            ))}
          </Select>
        </label>
        <label className="min-w-40 flex-1 space-y-1 text-xs">
          <span className="block font-medium">{t('reg.who')}</span>
          <Select value={contactId} onChange={(e) => setContactId(e.target.value)}>
            <option value="">{t('reg.newFromSender')}</option>
            {(contacts.data?.items ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.email ? ` · ${c.email}` : ''}
              </option>
            ))}
          </Select>
        </label>
        <Button variant="primary" disabled={!eventId} busy={busy} onClick={() => void submit()}>
          {t('reg.take')}
        </Button>
      </div>
    </div>
  );
}
