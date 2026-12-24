import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Baby, FileDown, Plus, Trash2, UserPlus, Users, X, IdCard } from 'lucide-react';
import type { Companion, EventRegistrationsDto, GuestField, ProjectEventDto, RegistrationDto, SeatingDto, SeatingTable } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';

/**
 * ADR 0343: Gästeliste und Sitzplan eines Termins – auf den Anmeldungen (gleiche Rechte wie Personendaten).
 * Gäste: Gruppe, Menü, Hinweise, Begleitpersonen. Sitzplan: Tische, Gäste per Ziehen oder Antippen zuordnen.
 * Zahlen: Menüs, Kinder, Hinweise für die Küche. Alles speichert automatisch.
 */
type Tab = 'guests' | 'seating' | 'numbers';
type Fields = Pick<RegistrationDto, 'menu' | 'diet' | 'group' | 'extra' | 'companions'>;
interface Person {
  key: string;
  regId: string;
  name: string;
  child: boolean;
  menu: string;
  diet: string;
  group: string;
  extra: Record<string, string | boolean>;
}

/** ADR 0349: Vorlagen für die Auswahl und Angaben – Essen, Tagung, Sitzung, ohne */
const PRESETS = {
  food: { choiceLabel: 'gl.p.food.label', menus: ['gl.p.food.o1', 'gl.p.food.o2', 'gl.p.food.o3', 'gl.p.food.o4'], fields: [] as { k: string; kind: GuestField['kind'] }[] },
  conference: { choiceLabel: 'gl.p.conf.label', menus: [], fields: [{ k: 'gl.p.conf.f1', kind: 'check' as const }, { k: 'gl.p.conf.f2', kind: 'text' as const }, { k: 'gl.p.conf.f3', kind: 'check' as const }] },
  meeting: { choiceLabel: 'gl.p.meet.label', menus: [], fields: [{ k: 'gl.p.meet.f1', kind: 'check' as const }, { k: 'gl.p.meet.f2', kind: 'text' as const }] },
  none: { choiceLabel: 'gl.p.none.label', menus: [], fields: [] },
} as const;
const localId = () => Math.random().toString(36).slice(2, 10);
const regKey = (pid: string, eventId: string) => ['p', pid, 'people', 'event', eventId] as const;
const seatKey = (pid: string, eventId: string) => ['p', pid, 'people', 'seating', eventId] as const;

export function personsOf(regs: readonly RegistrationDto[]): Person[] {
  const out: Person[] = [];
  for (const r of [...regs].filter((x) => x.state === 'confirmed').sort((a, b) => a.contactName.localeCompare(b.contactName, 'de'))) {
    out.push({ key: r.id, regId: r.id, name: r.contactName, child: false, menu: r.menu, diet: r.diet, group: r.group, extra: r.extra ?? {} });
    r.companions.forEach((m, i) => out.push({ key: `${r.id}:${m.id}`, regId: r.id, name: m.name || t('gl.companionOf', { n: i + 1, name: r.contactName }), child: m.child, menu: m.menu, diet: m.diet, group: r.group, extra: m.extra ?? {} }));
  }
  return out;
}

export default function GuestsSheet({ event: e, pid, canWrite, onClose }: { event: ProjectEventDto; pid: string; canWrite: boolean; onClose: () => void }) {
  const regs = useQuery({ queryKey: regKey(pid, e.id), queryFn: () => api.get<EventRegistrationsDto>(`/api/events/${e.id}/registrations`) });
  const seating = useQuery({ queryKey: seatKey(pid, e.id), queryFn: () => api.get<SeatingDto>(`/api/events/${e.id}/seating`) });
  const [tab, setTab] = useState<Tab>('guests');
  const s = useSeating(e.id, pid, seating.data);
  const items = useMemo(() => (regs.data?.items ?? []).filter((r) => r.state === 'confirmed' || r.state === 'requested'), [regs.data]);
  const persons = useMemo(() => personsOf(regs.data?.items ?? []), [regs.data]);
  const tabs: { id: Tab; label: string }[] = [
    { id: 'guests', label: t('gl.tabGuests', { n: persons.length }) },
    { id: 'seating', label: t('gl.tabSeating') },
    { id: 'numbers', label: t('gl.tabNumbers') },
  ];
  return (
    <Sheet open onClose={onClose} title={t('gl.title', { title: e.title })} wide>
      <div className="space-y-4" data-guests="">
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={t('gl.tabs')} className="flex flex-wrap gap-1">
            {tabs.map((x) => (
              <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => setTab(x.id)} data-guests-tab={x.id} className={`min-h-11 rounded-lg px-3 text-sm ${tab === x.id ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}>
                {x.label}
              </button>
            ))}
          </div>
          <a href={`/api/events/${e.id}/guests.pdf`} download className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900" data-guests-pdf="">
            <FileDown className="size-4" aria-hidden /> {t('gl.pdf')}
          </a>
          <a href={`/api/events/${e.id}/cards.pdf`} download className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800" title={t('gl.cardsHint')} data-guests-cards="">
            <IdCard className="size-4" aria-hidden /> {t('gl.cards')}
          </a>
        </div>
        {!regs.data || !s.value ? (
          <p className="text-sm text-zinc-500">{t('common.loading')}</p>
        ) : tab === 'guests' ? (
          <Guests pid={pid} eventId={e.id} items={items} seating={s.value} canWrite={canWrite} onSeating={(patch) => s.change({ ...s.value!, ...patch })} />
        ) : tab === 'seating' ? (
          <Seating persons={persons} value={s.value} canWrite={canWrite} onChange={s.change} />
        ) : (
          <Numbers persons={persons} value={s.value} />
        )}
      </div>
    </Sheet>
  );
}

/** Seating state with autosave; a conflict keeps my plan and continues from the newer version */
function useSeating(eventId: string, pid: string, server: SeatingDto | undefined) {
  const [value, setValue] = useState<SeatingDto | undefined>(server);
  const version = useRef(server?.version ?? 0);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (server && !dirty.current) {
      version.current = server.version;
      setValue(server);
    }
  }, [server]);
  const save = async (next: SeatingDto): Promise<void> => {
    try {
      const d = await api.patch<SeatingDto>(`/api/events/${eventId}/seating`, { opId: newOpId(), expectedVersion: version.current, patch: { menus: next.menus, tables: next.tables, places: next.places, choiceLabel: next.choiceLabel.trim() || t('gl.p.none.label'), fields: next.fields.map((f) => ({ ...f, name: f.name.trim() || '?' })) } });
      version.current = d.version;
      dirty.current = false;
      queryClient.setQueryData(seatKey(pid, eventId), d);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.body.current) {
        version.current = (err.body.current as SeatingDto).version;
        return save(next);
      }
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
      dirty.current = false;
      void queryClient.invalidateQueries({ queryKey: seatKey(pid, eventId) });
    }
  };
  const change = (next: SeatingDto) => {
    setValue(next);
    dirty.current = true;
    clearTimeout(timer.current);
    pending.current = next;
    timer.current = setTimeout(() => ((pending.current = null), void save(next)), 500);
  };
  // closing the sheet must not drop a pending edit
  const pending = useRef<SeatingDto | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (pending.current) void saveRef.current(pending.current);
  }, []);
  return { value, change };
}

function Guests({ pid, eventId, items, seating, canWrite, onSeating }: { pid: string; eventId: string; items: RegistrationDto[]; seating: SeatingDto; canWrite: boolean; onSeating: (p: Partial<SeatingDto>) => void }) {
  const menus = seating.menus;
  const onMenus = (m: string[]) => onSeating({ menus: m });
  const [menu, setMenu] = useState('');
  const applyPreset = (k: keyof typeof PRESETS) => {
    const p = PRESETS[k];
    onSeating({ choiceLabel: t(p.choiceLabel as MessageKey), menus: p.menus.map((m) => t(m as MessageKey)), fields: [...seating.fields, ...p.fields.filter((f) => !seating.fields.some((x) => x.name === t(f.k as MessageKey))).map((f) => ({ id: localId(), name: t(f.k as MessageKey), kind: f.kind }))].slice(0, 6) });
  };
  const groups = useMemo(() => [...new Set(items.map((r) => r.group).filter(Boolean))].sort(), [items]);
  const configured = menus.length > 0 || seating.fields.length > 0;
  const [setupOpen, setSetupOpen] = useState(false);
  const add = () => {
    const m = menu.trim();
    if (!m || menus.some((x) => x.toLowerCase() === m.toLowerCase())) return;
    onMenus([...menus, m]);
    setMenu('');
  };
  return (
    <div className="space-y-4">
      {/* klein starten: eine Liste genügt – Auswahl und eigene Angaben erst, wenn sie gebraucht werden */}
      {!configured && !setupOpen ? (
        canWrite && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-zinc-300 p-3 text-sm dark:border-zinc-700" data-guests-setup-start="">
            <span className="w-full text-zinc-600 dark:text-zinc-400">{t('gl.setupHint')}</span>
            <Select value="" onChange={(ev) => ev.target.value && (applyPreset(ev.target.value as keyof typeof PRESETS), setSetupOpen(true))} className="w-56" aria-label={t('gl.preset')} data-guests-preset="">
              <option value="">{t('gl.setupPick')}</option>
              {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).filter((k) => k !== 'none').map((k) => (
                <option key={k} value={k}>{t(`gl.preset.${k}` as MessageKey)}</option>
              ))}
            </Select>
            <Button variant="ghost" onClick={() => setSetupOpen(true)} data-guests-setup-own="">
              {t('gl.setupOwn')}
            </Button>
          </div>
        )
      ) : !setupOpen ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-zinc-50 px-3 py-2 text-sm dark:bg-zinc-900" data-guests-setup-summary="">
          <span className="min-w-0 flex-1">
            {menus.length > 0 && (
              <span>
                <span className="font-medium">{seating.choiceLabel}:</span> {menus.join(' · ')}
              </span>
            )}
            {menus.length > 0 && seating.fields.length > 0 && <span className="text-zinc-400"> · </span>}
            {seating.fields.length > 0 && (
              <span>
                <span className="font-medium">{t('gl.fieldsShort')}:</span> {seating.fields.map((f) => f.name).join(' · ')}
              </span>
            )}
          </span>
          {canWrite && (
            <Button variant="ghost" onClick={() => setSetupOpen(true)} data-guests-setup-edit="">
              {t('gl.setupEdit')}
            </Button>
          )}
        </div>
      ) : (
        <>
      <section className="space-y-2 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900" data-guests-menus="">
          <div className="flex flex-wrap items-end gap-2">
            {canWrite && (
              <label className="text-sm">
                <span className="mb-1 block">{t('gl.preset')}</span>
                <Select value="" onChange={(ev) => ev.target.value && applyPreset(ev.target.value as keyof typeof PRESETS)} className="w-56" data-guests-preset="">
                  <option value="">{t('gl.presetPick')}</option>
                  {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((k) => (
                    <option key={k} value={k}>{t(`gl.preset.${k}` as MessageKey)}</option>
                  ))}
                </Select>
              </label>
            )}
            <label className="text-sm">
              <span className="mb-1 block">{t('gl.choiceLabel')}</span>
              <Input value={seating.choiceLabel} maxLength={40} disabled={!canWrite} onChange={(ev) => onSeating({ choiceLabel: ev.target.value || ' ' })} onBlur={(ev) => !ev.target.value.trim() && onSeating({ choiceLabel: t('gl.p.none.label') })} className="w-48" data-guests-choice-label="" />
            </label>
          </div>
          <h3 className="text-sm font-semibold">{t('gl.options', { label: seating.choiceLabel })}</h3>
          <div className="flex flex-wrap items-center gap-2">
            {menus.map((m) => (
              <span key={m} className="inline-flex items-center gap-1 rounded-full bg-white py-0.5 pr-1 pl-3 text-sm shadow-sm dark:bg-zinc-800" data-menu={m}>
                {m}
                {canWrite && (
                  <button type="button" className="grid size-8 place-items-center rounded-full hover:bg-zinc-100 dark:hover:bg-zinc-700" aria-label={t('gl.menuRemove', { name: m })} onClick={() => onMenus(menus.filter((x) => x !== m))}>
                    <X className="size-3.5" aria-hidden />
                  </button>
                )}
              </span>
            ))}
            {!menus.length && <span className="text-sm text-zinc-500">{t('gl.menusNone')}</span>}
          </div>
          {canWrite && (
            <form className="flex flex-wrap gap-2" onSubmit={(ev) => (ev.preventDefault(), add())}>
              <Input value={menu} maxLength={60} placeholder={t('gl.menuPlaceholder')} onChange={(ev) => setMenu(ev.target.value)} className="w-56" data-menu-new="" />
              <Button type="submit" disabled={!menu.trim()}>
                <Plus className="size-4" aria-hidden /> {t('gl.menuAdd')}
              </Button>
            </form>
          )}
        </section>
        <section className="space-y-2 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900" data-guests-fields="">
          <h3 className="text-sm font-semibold">{t('gl.fields')}</h3>
          {!seating.fields.length && <p className="text-xs text-zinc-500">{t('gl.fieldsHint')}</p>}
          {seating.fields.map((f, i) => (
            <div key={f.id} className="flex flex-wrap items-center gap-2" data-guest-field={f.name}>
              <Input value={f.name} maxLength={40} disabled={!canWrite} aria-label={t('gl.fieldName')} onChange={(ev) => onSeating({ fields: seating.fields.map((x, n) => (n === i ? { ...x, name: ev.target.value || ' ' } : x)) })} className="w-56" />
              <Select value={f.kind} disabled={!canWrite} aria-label={t('gl.fieldKind')} onChange={(ev) => onSeating({ fields: seating.fields.map((x, n) => (n === i ? { ...x, kind: ev.target.value as GuestField['kind'] } : x)) })} className="w-40">
                <option value="check">{t('gl.kind.check')}</option>
                <option value="text">{t('gl.kind.text')}</option>
              </Select>
              {canWrite && (
                <button type="button" className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('gl.fieldRemove', { name: f.name })} onClick={() => onSeating({ fields: seating.fields.filter((_, n) => n !== i) })}>
                  <Trash2 className="size-4" aria-hidden />
                </button>
              )}
            </div>
          ))}
          {canWrite && seating.fields.length < 6 && (
            <Button variant="ghost" onClick={() => onSeating({ fields: [...seating.fields, { id: localId(), name: t('gl.fieldN', { n: seating.fields.length + 1 }), kind: 'check' }] })} data-guest-field-add="">
              <Plus className="size-4" aria-hidden /> {t('gl.fieldAdd')}
            </Button>
          )}
        </section>
          {canWrite && (
            <Button variant="ghost" onClick={() => setSetupOpen(false)} data-guests-setup-done="">
              {t('gl.setupDone')}
            </Button>
          )}
        </>
      )}
      <datalist id={`groups-${eventId}`}>
        {groups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      {items.length ? (
        <ul className="space-y-2">
          {items.map((r) => (
            <GuestRow key={r.id} pid={pid} eventId={eventId} r={r} menus={menus} label={seating.choiceLabel} fields={seating.fields} canWrite={canWrite} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-zinc-500">{t('gl.none')}</p>
      )}
    </div>
  );
}

function MenuSelect({ value, menus, disabled, label, onChange, ...data }: { value: string; menus: string[]; disabled: boolean; label: string; onChange: (v: string) => void } & { [k: `data-${string}`]: string }) {
  const options = value && !menus.includes(value) ? [...menus, value] : menus;
  return (
    <Select value={value} disabled={disabled} aria-label={label} onChange={(ev) => onChange(ev.target.value)} {...data}>
      <option value="">{t('gl.menuNone')}</option>
      {options.map((m) => (
        <option key={m} value={m}>{m}</option>
      ))}
    </Select>
  );
}

/** ADR 0349: own guest fields – yes/no as checkbox, text as field */
function ExtraInputs({ fields, value, disabled, onChange }: { fields: GuestField[]; value: Record<string, string | boolean>; disabled: boolean; onChange: (v: Record<string, string | boolean>) => void }) {
  if (!fields.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-guest-extra="">
      {fields.map((f) =>
        f.kind === 'check' ? (
          <label key={f.id} className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={value[f.id] === true} disabled={disabled} onChange={(ev) => onChange({ ...value, [f.id]: ev.target.checked })} data-guest-extra-check={f.name} />
            {f.name}
          </label>
        ) : (
          <Input key={f.id} value={typeof value[f.id] === 'string' ? (value[f.id] as string) : ''} maxLength={200} disabled={disabled} placeholder={f.name} aria-label={f.name} onChange={(ev) => onChange({ ...value, [f.id]: ev.target.value })} className="w-56" data-guest-extra-text={f.name} />
        ),
      )}
    </div>
  );
}

/** One registration: autosaves its fields (conflict → continue from the newer version) */
function GuestRow({ pid, eventId, r, menus, label, fields, canWrite }: { pid: string; eventId: string; r: RegistrationDto; menus: string[]; label: string; fields: GuestField[]; canWrite: boolean }) {
  const pick = (x: RegistrationDto): Fields => ({ menu: x.menu, diet: x.diet, group: x.group, extra: x.extra ?? {}, companions: x.companions });
  const [v, setV] = useState<Fields>(() => pick(r));
  const version = useRef(r.version);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!dirty.current && r.version !== version.current) {
      version.current = r.version;
      setV(pick(r));
    }
  }, [r]);
  const save = async (next: Fields): Promise<void> => {
    try {
      const d = await api.patch<RegistrationDto>(`/api/projects/${pid}/registrations/${r.id}`, { opId: newOpId(), expectedVersion: version.current, patch: next });
      version.current = d.version;
      dirty.current = false;
      queryClient.setQueryData<EventRegistrationsDto>(regKey(pid, eventId), (x) => (x ? { ...x, items: x.items.map((y) => (y.id === d.id ? d : y)) } : x));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.body.current) {
        version.current = (err.body.current as RegistrationDto).version;
        return save(next);
      }
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    }
  };
  const change = (next: Fields) => {
    setV(next);
    dirty.current = true;
    clearTimeout(timer.current);
    pending.current = next;
    timer.current = setTimeout(() => ((pending.current = null), void save(next)), 700);
  };
  // leaving the tab must not drop a pending edit: flush it instead of cancelling
  const pending = useRef<Fields | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (pending.current) void saveRef.current(pending.current);
  }, []);
  const ro = !canWrite;
  const setComp = (i: number, patch: Partial<Companion>) => change({ ...v, companions: v.companions.map((c, n) => (n === i ? { ...c, ...patch } : c)) });
  return (
    <li className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-guest={r.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 font-medium break-words">{r.contactName}</span>
        {r.state === 'requested' && <span className="rounded-full bg-amber-100 px-2 text-xs text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">{t('gl.requested')}</span>}
        <span className="text-xs text-zinc-500">{t(v.companions.length ? 'gl.persons' : 'gl.person1', { n: 1 + v.companions.length })}</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <Input value={v.group} maxLength={60} disabled={ro} list={`groups-${eventId}`} placeholder={t('gl.group')} aria-label={t('gl.group')} onChange={(ev) => change({ ...v, group: ev.target.value })} data-guest-group="" />
        {(menus.length > 0 || v.menu) && <MenuSelect value={v.menu} menus={menus} disabled={ro} label={label} onChange={(menu) => change({ ...v, menu })} data-guest-menu="" />}
        <Input value={v.diet} maxLength={300} disabled={ro} placeholder={t('gl.diet')} aria-label={t('gl.diet')} onChange={(ev) => change({ ...v, diet: ev.target.value })} data-guest-diet="" />
      </div>
      <ExtraInputs fields={fields} value={v.extra} disabled={ro} onChange={(extra) => change({ ...v, extra })} />
      {v.companions.length > 0 && (
        <ul className="space-y-2 border-l-2 border-zinc-200 pl-3 dark:border-zinc-700">
          {v.companions.map((c, i) => (
            <li key={c.id} className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto_auto]" data-companion={c.id}>
              <Input value={c.name} maxLength={200} disabled={ro} placeholder={t('gl.companionName', { n: i + 1 })} aria-label={t('gl.companionName', { n: i + 1 })} onChange={(ev) => setComp(i, { name: ev.target.value })} data-companion-name="" />
              {(menus.length > 0 || c.menu) && <MenuSelect value={c.menu} menus={menus} disabled={ro} label={label} onChange={(menu) => setComp(i, { menu })} data-companion-menu="" />}
              <Input value={c.diet} maxLength={300} disabled={ro} placeholder={t('gl.diet')} aria-label={t('gl.diet')} onChange={(ev) => setComp(i, { diet: ev.target.value })} />
              {fields.length > 0 && (
                <div className="sm:col-span-5">
                  <ExtraInputs fields={fields} value={c.extra ?? {}} disabled={ro} onChange={(extra) => setComp(i, { extra })} />
                </div>
              )}
              <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={c.child} disabled={ro} onChange={(ev) => setComp(i, { child: ev.target.checked })} />
                <Baby className="size-4" aria-hidden /> {t('gl.child')}
              </label>
              {!ro && (
                <button type="button" className="grid size-11 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('gl.companionRemove')} onClick={() => change({ ...v, companions: v.companions.filter((_, n) => n !== i) })}>
                  <Trash2 className="size-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!ro && v.companions.length < 20 && (
        <Button variant="ghost" onClick={() => change({ ...v, companions: [...v.companions, { id: localId(), name: '', menu: '', child: false, diet: '', extra: {} }] })} data-companion-add="">
          <UserPlus className="size-4" aria-hidden /> {t('gl.companionAdd')}
        </Button>
      )}
    </li>
  );
}

/** Seating: people without a place on the left (or on top), tables as cards. Drag, or tap a person and then a table. */
function Seating({ persons, value, canWrite, onChange }: { persons: Person[]; value: SeatingDto; canWrite: boolean; onChange: (v: SeatingDto) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const keys = new Set(persons.map((p) => p.key));
  const places = Object.fromEntries(Object.entries(value.places).filter(([k]) => keys.has(k)));
  const free = persons.filter((p) => !places[p.key]);
  const place = (key: string, tableId: string | null) => {
    const next = { ...places };
    if (tableId) next[key] = tableId;
    else delete next[key];
    onChange({ ...value, places: next });
    setPicked(null);
  };
  const setTable = (id: string, patch: Partial<SeatingTable>) => onChange({ ...value, tables: value.tables.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const addTable = () => onChange({ ...value, tables: [...value.tables, { id: localId(), name: t('gl.tableN', { n: value.tables.length + 1 }), seats: 8, shape: 'round', note: '' }] });
  const drop = (tableId: string | null) => (ev: DragEvent) => {
    ev.preventDefault();
    const key = ev.dataTransfer.getData('text/x-werft-guest');
    if (key) place(key, tableId);
  };
  const chip = (p: Person, inTable: boolean) => (
    <span
      key={p.key}
      draggable={canWrite}
      onDragStart={(ev) => ev.dataTransfer.setData('text/x-werft-guest', p.key)}
      className={`inline-flex max-w-full items-center gap-1 rounded-full border py-0.5 text-sm ${picked === p.key ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10' : 'border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-900'} ${inTable ? 'pr-1 pl-3' : 'px-0'}`}
      data-seat-person={p.key}
    >
      {inTable ? (
        <span className="truncate">{p.name}</span>
      ) : (
        <button type="button" disabled={!canWrite} aria-pressed={picked === p.key} onClick={() => setPicked(picked === p.key ? null : p.key)} className="min-h-8 truncate px-3">
          {p.name}
        </button>
      )}
      {p.child && <Baby className="size-3.5 shrink-0 text-zinc-500" aria-label={t('gl.child')} />}
      {p.menu && <span className="shrink-0 rounded-full bg-zinc-100 px-2 text-xs dark:bg-zinc-800">{p.menu}</span>}
      {inTable && canWrite && (
        <button type="button" className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('gl.unseat', { name: p.name })} onClick={() => place(p.key, null)}>
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </span>
  );
  return (
    <div className="space-y-4" data-seating="">
      <section className="space-y-2 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900" onDragOver={(ev) => ev.preventDefault()} onDrop={drop(null)} data-seat-free="">
        <h3 className="text-sm font-semibold">{t('gl.free', { n: free.length })}</h3>
        {free.length ? <div className="flex flex-wrap gap-2">{free.map((p) => chip(p, false))}</div> : <p className="text-sm text-zinc-500">{t('gl.allSeated')}</p>}
        {picked && <p className="text-xs text-zinc-600 dark:text-zinc-400" role="status">{t('gl.pickHint')}</p>}
      </section>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
        {value.tables.map((tb) => {
          const at = persons.filter((p) => places[p.key] === tb.id);
          const over = at.length > tb.seats;
          return (
            <section key={tb.id} className={`space-y-2 rounded-xl border p-3 ${over ? 'border-red-400' : 'border-zinc-200 dark:border-zinc-800'}`} onDragOver={(ev) => ev.preventDefault()} onDrop={drop(tb.id)} data-seat-table={tb.id}>
              <div className="flex items-center gap-2">
                <Input value={tb.name} maxLength={60} disabled={!canWrite} aria-label={t('gl.tableName')} onChange={(ev) => setTable(tb.id, { name: ev.target.value || tb.name })} className="font-semibold" />
                {canWrite && (
                  <button type="button" className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label={t('gl.tableRemove', { name: tb.name })} onClick={() => onChange({ ...value, tables: value.tables.filter((x) => x.id !== tb.id) })}>
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className={`tabular-nums ${over ? 'font-semibold text-red-700 dark:text-red-400' : ''}`} data-seat-count={`${at.length}/${tb.seats}`}>
                  <Users className="mr-1 inline size-4" aria-hidden />
                  {t('gl.seatsOf', { n: at.length, of: tb.seats })}
                </span>
                {canWrite && (
                  <label className="ml-auto inline-flex items-center gap-1 text-xs text-zinc-500">
                    {t('gl.seats')}
                    <Input type="number" min={1} max={100} value={tb.seats} onChange={(ev) => setTable(tb.id, { seats: Math.max(1, Math.min(100, Math.round(Number(ev.target.value) || 1))) })} className="w-20" />
                  </label>
                )}
              </div>
              <Input value={tb.note ?? ''} maxLength={200} disabled={!canWrite} placeholder={t('gl.tableNote')} aria-label={t('gl.tableNote')} onChange={(ev) => setTable(tb.id, { note: ev.target.value })} data-seat-table-note="" />
              <div className="flex min-h-11 flex-wrap gap-2">{at.map((p) => chip(p, true))}</div>
              {picked && canWrite && (
                <Button variant="primary" onClick={() => place(picked, tb.id)} data-seat-here="">
                  {t('gl.seatHere')}
                </Button>
              )}
            </section>
          );
        })}
      </div>
      {canWrite && (
        <Button onClick={addTable} data-table-add="">
          <Plus className="size-4" aria-hidden /> {t('gl.tableAdd')}
        </Button>
      )}
    </div>
  );
}

function Numbers({ persons, value }: { persons: Person[]; value: SeatingDto }) {
  const keys = new Set(persons.map((p) => p.key));
  const placed = Object.entries(value.places).filter(([k, tb]) => keys.has(k) && value.tables.some((x) => x.id === tb)).length;
  const counts = new Map<string, number>(value.menus.map((m) => [m, 0]));
  for (const p of persons) counts.set(p.menu, (counts.get(p.menu) ?? 0) + 1);
  const children = persons.filter((p) => p.child).length;
  const noteOf = (p: Person) => [p.diet.trim(), ...value.fields.filter((f) => f.kind === 'text' && typeof p.extra[f.id] === 'string' && (p.extra[f.id] as string).trim()).map((f) => `${f.name}: ${p.extra[f.id]}`)].filter(Boolean).join(' · ');
  const notes = persons.filter((p) => noteOf(p));
  return (
    <div className="space-y-4" data-guest-numbers="">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [t('gl.nPersons'), persons.length],
          [t('gl.nChildren'), children],
          [t('gl.nSeated'), placed],
          [t('gl.nFree'), persons.length - placed],
        ].map(([l, n]) => (
          <div key={l as string} className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-900">
            <dt className="text-xs text-zinc-500">{l}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      <section>
        <h3 className="mb-2 text-sm font-semibold">{value.choiceLabel}</h3>
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
          {[...counts.entries()]
            .filter(([m, n]) => m || n)
            .map(([m, n]) => (
              <li key={m || '-'} className="flex justify-between px-3 py-2" data-menu-count={m || '-'}>
                <span>{m || t('gl.menuNone')}</span>
                <span className="font-semibold tabular-nums">{n}</span>
              </li>
            ))}
        </ul>
      </section>
      {value.fields.some((f) => f.kind === 'check') && (
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800" data-guest-field-counts="">
          {value.fields.filter((f) => f.kind === 'check').map((f) => (
            <li key={f.id} className="flex justify-between px-3 py-2" data-field-count={f.name}>
              <span>{f.name}</span>
              <span className="font-semibold tabular-nums">{persons.filter((p) => p.extra[f.id] === true).length}</span>
            </li>
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold">{t('gl.notes')}</h3>
          <ul className="space-y-1 text-sm">
            {notes.map((p) => (
              <li key={p.key}>
                <span className="font-medium">{p.name}:</span> {noteOf(p)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
