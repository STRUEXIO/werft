import '../../i18n/deLazy.js';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Armchair, UserMinus, Users } from 'lucide-react';
import type { EventRegistrationsDto, PlanElement, PlanSeatingDto, SeatingDto, SeatingTable } from '@werft/contracts';
import { choicesText } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Select } from '../../ui/ui.js';
import { personsOf } from '../schedule/GuestsSheet.js';

/**
 * ADR 0357 Teil 2: Plan und Gästeliste. Tische eines Plans können Tische der Gästeliste des Termins sein – Name und
 * Plätze kommen dann aus der Gästeliste, besetzte Plätze sind ausgefüllt. Wer Personendaten sieht, setzt Gäste direkt
 * im Plan (Auswahl oder Ziehen auf einen Tisch); alle anderen sehen nur Zahlen.
 */
const regKey = (pid: string, eventId: string) => ['p', pid, 'people', 'event', eventId] as const;
const seatKey = (pid: string, eventId: string) => ['p', pid, 'people', 'seating', eventId] as const;
const localId = () => Math.random().toString(36).slice(2, 10);
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
export type GuestPerson = ReturnType<typeof personsOf>[number];

export function usePlanGuests(pid: string, eventId: string | null, enabled: boolean) {
  const on = !!eventId && enabled;
  const seating = useQuery({ queryKey: seatKey(pid, eventId ?? ''), queryFn: () => api.get<SeatingDto>(`/api/events/${eventId}/seating`), enabled: on, retry: false });
  const regs = useQuery({ queryKey: regKey(pid, eventId ?? ''), queryFn: () => api.get<EventRegistrationsDto>(`/api/events/${eventId}/registrations`), enabled: on && !!seating.data, retry: false });
  const persons = useMemo(() => (regs.data ? personsOf(regs.data.items) : null), [regs.data]);
  const allowed = !!seating.data && !!persons;
  /** Belegung aus den Personendaten – sofort nach jeder Zuordnung, ohne auf den Plan zu warten */
  const local = useMemo<PlanSeatingDto | null>(() => {
    const s = seating.data;
    if (!s || !persons) return null;
    const keys = new Set(persons.map((p) => p.key));
    const at = new Map(s.tables.map((tb) => [tb.id, { taken: 0, choices: {} as Record<string, number> }]));
    let unseated = 0;
    for (const p of persons) {
      const x = s.places[p.key] ? at.get(s.places[p.key]!) : undefined;
      if (!x) {
        unseated++;
        continue;
      }
      x.taken++;
      if (p.menu) x.choices[p.menu] = (x.choices[p.menu] ?? 0) + 1;
    }
    void keys;
    return { choiceLabel: s.choiceLabel, unseated, tables: s.tables.map((tb) => ({ id: tb.id, name: tb.name, seats: tb.seats, shape: tb.shape, ...at.get(tb.id)! })) };
  }, [seating.data, persons]);

  async function patch(p: { tables?: SeatingTable[]; places?: Record<string, string> }) {
    const cur = seating.data!;
    try {
      const d = await api.patch<SeatingDto>(`/api/events/${eventId}/seating`, { opId: newOpId(), expectedVersion: cur.version, patch: p });
      queryClient.setQueryData(seatKey(pid, eventId!), d);
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'plans'] });
      return d;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) void seating.refetch();
      fail(e);
      return null;
    }
  }
  const assign = (key: string, tableId: string | null) => {
    const places = { ...seating.data!.places };
    if (tableId) places[key] = tableId;
    else delete places[key];
    return patch({ places });
  };
  return { seating: seating.data, persons, allowed, local, assign, patch };
}
export type PlanGuests = ReturnType<typeof usePlanGuests>;

/** Einstellungen des Plans: Tische der Gästeliste einzeichnen oder Tische des Plans in die Gästeliste übernehmen */
export function GuestListSection({ els, seating, guests, onAddTables, onLink, pid, eventId }: { els: PlanElement[]; seating: PlanSeatingDto | null; guests: PlanGuests; onAddTables: (tables: PlanSeatingDto['tables']) => void; onLink: (links: Map<string, string>) => void; pid: string; eventId: string }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const linked = new Set(els.map((e) => e.tableId).filter(Boolean));
  const missing = (seating?.tables ?? []).filter((tb) => !linked.has(tb.id));
  const loose = els.filter((e) => (e.kind === 'round' || e.kind === 'rect') && !(e.tableId && seating?.tables.some((tb) => tb.id === e.tableId)));
  async function takeOver() {
    setBusy(true);
    const add = loose.map((e, i) => ({ el: e.id, table: { id: localId(), name: (e.label || t('plans.tableN', { n: (guests.seating?.tables.length ?? 0) + i + 1 })).slice(0, 60), seats: Math.max(1, Math.min(100, e.seats || 1)), shape: e.kind === 'rect' ? ('long' as const) : ('round' as const), note: '' } }));
    const d = await guests.patch({ tables: [...(guests.seating?.tables ?? []), ...add.map((x) => x.table)] });
    setBusy(false);
    if (d) {
      onLink(new Map(add.map((x) => [x.el, x.table.id])));
      toast(t('plans.tablesTaken', { n: add.length }), { kind: 'success' });
    }
  }
  return (
    <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900" data-plan-guestlist="">
      <p className="flex items-center gap-2 font-medium">
        <Users className="size-4" aria-hidden /> {t('plans.guestList')}
      </p>
      {seating ? (
        <p className="text-xs text-zinc-600 dark:text-zinc-400">{t(seating.unseated ? 'plans.guestsUnseated' : 'plans.guestsAllSeated', { n: seating.unseated })}</p>
      ) : (
        <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('plans.guestListNone')}</p>
      )}
      {missing.length > 0 && (
        <Button onClick={() => onAddTables(missing)} data-plan-tables-draw="">
          <Armchair className="size-4" aria-hidden /> {t('plans.tablesDraw', { n: missing.length })}
        </Button>
      )}
      {guests.allowed && loose.length > 0 && (
        <Button busy={busy} onClick={() => void takeOver()} data-plan-tables-take="">
          {t('plans.tablesTake', { n: loose.length })}
        </Button>
      )}
      {!guests.allowed && loose.length > 0 && !missing.length && <p className="text-xs text-zinc-500">{t('plans.tablesTakeNeedsPeople')}</p>}
      {guests.persons && !guests.persons.length && <p className="text-xs text-zinc-600 dark:text-zinc-400" data-plan-guests-none="">{t('plans.guestsNone')}</p>}
      {/* ADR 0361: Gäste hinzufügen und Gästeliste pflegen geschieht am Termin */}
      <Button variant="ghost" onClick={() => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { termin: eventId, terminbereich: 'gaeste' } })} data-plan-guests-manage="">
        <Users className="size-4" aria-hidden /> {t('plans.guestsManage')}
      </Button>
    </div>
  );
}

/** Am gewählten Tisch: mit einem Tisch der Gästeliste verbinden; Gäste am Tisch sehen, setzen, entfernen */
export function TableGuests({ e, seating, guests, others, canDraw, onLink }: { e: PlanElement; seating: PlanSeatingDto; guests: PlanGuests; others: Set<string>; canDraw: boolean; onLink: (tableId: string | undefined) => void }) {
  const table = e.tableId ? seating.tables.find((tb) => tb.id === e.tableId) : undefined;
  const free = seating.tables.filter((tb) => tb.id === e.tableId || !others.has(tb.id));
  const at = guests.persons && table ? guests.persons.filter((p) => guests.seating?.places[p.key] === table.id) : [];
  const unseated = guests.persons ? guests.persons.filter((p) => !guests.seating?.places[p.key] || !guests.seating.tables.some((tb) => tb.id === guests.seating!.places[p.key])) : [];
  const [pick, setPick] = useState('');
  useEffect(() => setPick(''), [e.id]);
  return (
    <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900" data-plan-table-guests="">
      {canDraw ? (
        <label className="block space-y-1">
          <span className="text-xs text-zinc-600 dark:text-zinc-400">{t('plans.tableLink')}</span>
          <Select value={e.tableId ?? ''} onChange={(x) => onLink(x.target.value || undefined)} data-plan-table-link="">
            <option value="">{t('plans.tableLinkNone')}</option>
            {free.map((tb) => (
              <option key={tb.id} value={tb.id}>
                {tb.name} · {t('plans.seats', { n: tb.seats })}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {table && (
        <>
          <p data-plan-table-occupancy="">
            <span className="font-medium">{t('plans.occupancy', { taken: table.taken, seats: table.seats })}</span>
            {table.taken > table.seats && <span className="ml-2 text-red-700">{t('plans.overbooked')}</span>}
          </p>
          {choicesText(table.choices) && (
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              {seating.choiceLabel}: {choicesText(table.choices)}
            </p>
          )}
          {canDraw && <p className="text-xs text-zinc-500">{t('plans.tableFromList')}</p>}
          {guests.allowed && (
            <>
              <ul className="space-y-1" data-plan-table-people="">
                {at.map((p) => (
                  <li key={p.key} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {p.name}
                      {p.menu ? <span className="text-xs text-zinc-500"> · {p.menu}</span> : null}
                    </span>
                    {canDraw && (
                      <button type="button" className="grid size-8 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800" aria-label={t('plans.unseat', { name: p.name })} title={t('plans.unseat', { name: p.name })} onClick={() => void guests.assign(p.key, null)} data-plan-unseat={p.name}>
                        <UserMinus className="size-4" aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {canDraw && unseated.length > 0 && (
                <div className="flex gap-2">
                  <Select value={pick} onChange={(x) => setPick(x.target.value)} aria-label={t('plans.seatPick')} data-plan-seat-pick="">
                    <option value="">{t('plans.seatPick')}</option>
                    {unseated.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  <Button disabled={!pick} onClick={() => void guests.assign(pick, table.id).then(() => setPick(''))} data-plan-seat-add="">
                    {t('plans.seatAdd')}
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Gäste ohne Platz – auf einen Tisch im Plan ziehen (oder am Tisch auswählen) */
export function UnseatedBar({ guests, onDrop }: { guests: PlanGuests; onDrop: (key: string, clientX: number, clientY: number) => void }) {
  const [drag, setDrag] = useState<{ key: string; name: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!drag) return;
    const move = (ev: PointerEvent) => setDrag((d) => (d ? { ...d, x: ev.clientX, y: ev.clientY } : d));
    const up = (ev: PointerEvent) => {
      onDrop(drag.key, ev.clientX, ev.clientY);
      setDrag(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [drag?.key]);
  if (!guests.persons || !guests.seating) return null;
  const tables = new Set(guests.seating.tables.map((tb) => tb.id));
  const unseated = guests.persons.filter((p) => !guests.seating!.places[p.key] || !tables.has(guests.seating!.places[p.key]!));
  if (!unseated.length) return null;
  return (
    <section className="space-y-2 border-b border-zinc-100 pb-3 dark:border-zinc-800" data-plan-unseated="">
      <h3 className="text-sm font-semibold">{t('plans.unseated', { n: unseated.length })}</h3>
      <p className="text-xs text-zinc-500">{t('plans.unseatedHint')}</p>
      <ul className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
        {unseated.map((p) => (
          <li key={p.key}>
            <button
              type="button"
              onPointerDown={(ev) => {
                ev.preventDefault();
                setDrag({ key: p.key, name: p.name, x: ev.clientX, y: ev.clientY });
              }}
              className="inline-flex min-h-9 cursor-grab touch-none items-center gap-1 rounded-full border border-zinc-300 bg-white px-3 text-sm hover:border-[var(--color-accent)] dark:border-zinc-700 dark:bg-zinc-950"
              data-plan-guest={p.name}
            >
              {p.name}
              {p.menu ? <span className="text-xs text-zinc-500">· {p.menu}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {drag && (
        <span className="pointer-events-none fixed z-50 rounded-full bg-zinc-900 px-3 py-1 text-sm text-white shadow-lg" style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {drag.name}
        </span>
      )}
    </section>
  );
}
