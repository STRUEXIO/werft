import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CalendarDays, Plus, Trash2, X } from 'lucide-react';
import { FIELD_KINDS, FIELD_OPTIONS_MAX, FIELD_PERSONS_MAX, FIELDS_MAX, LABEL_COLORS, normalizeColor, PERSON_SOURCES, type FieldKind, type PersonSource } from '@werft/domain';
import type { ContactNameDto, CustomFieldDto, FieldOptionDto, FieldValue, ProjectMemberDto, ProjectSnapshotDto, TaskDto } from '@werft/contracts';
import { formatDate, t, type MessageKey, locale, parseDecimal, decimalText } from '../../i18n/index.js';
import { ConfirmDialog } from '../../ui/Dialog.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Select } from '../../ui/ui.js';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { addContactName, useContactNames } from './contactNames.js';
import { eventLabel, personIds, useProjectEvents } from './fieldView.js';
export { eventLabel, eventLabels, FieldValueView, fieldText, personIds, useProjectEvents } from './fieldView.js';
import { createField, deleteField, setFieldValues, updateField } from './fieldActions.js';
import { chipStyle, ColorDot, labelSwatches } from './Labels.js';
import { ColorButton } from '../../ui/ColorPicker.js';

/**
 * Eigene Felder (P18, ADR 0021). Klein anfangen: Ohne Feld erscheint nirgends etwas. Angelegt werden Felder im
 * Projektmenü („Felder …“); danach stehen sie in den Details jeder Aufgabe und als Spalten in der Tabelle.
 */

export const kindName = (k: FieldKind) => t(`fields.kind.${k}` as MessageKey);

/** ADR 0239: Dubletten-Hinweis – ähnliche Namen (ohne Titel, Groß-/Kleinschreibung, Akzente; Teil oder gleiches Wort) */
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(dr|prof|frau|herr|hr|fr)\b\.?/g, ' ')
    .replace(/[^a-z0-9ß]+/g, ' ')
    .trim();
export function similarName(existing: string, typed: string): boolean {
  const a = norm(existing);
  const b = norm(typed);
  if (b.length < 3 || !a) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const wa = a.split(' ').filter((w) => w.length >= 3);
  return b.split(' ').some((w) => w.length >= 3 && wa.includes(w));
}

/**
 * ADR 0238/0239: Personenfeld – je nach Quelle Mitglieder, Personen ohne Konto (Kontakte, auch direkt nur mit Namen
 * anlegen) oder beides; mit „Mehrere Personen“ als Liste
 */
function PersonInput({ field: f, task, value, save, members, areaId }: { field: CustomFieldDto; task: TaskDto; value: FieldValue | undefined; save: (v: FieldValue | null) => void; members: ProjectMemberDto[]; areaId: string | null }) {
  const contacts = !!f.source;
  const people = f.source !== 'contacts';
  const q = useContactNames(task.projectId, contacts);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const known = q.data ?? [];
  const ids = personIds(value);
  const multiple = !!f.multiple;
  const pick = (id: string) => {
    if (!multiple) return save(id || null);
    if (!id || ids.includes(id)) return;
    save([...ids, id]);
  };
  const drop = (id: string) => {
    const rest = ids.filter((x) => x !== id);
    save(rest.length ? rest : null);
  };
  const similar = name.trim()
    ? [...(people ? members.map((m) => ({ id: m.userId, name: m.name })) : []), ...known].filter((c) => !ids.includes(c.id) && similarName(c.name, name)).slice(0, 5)
    : [];
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const c = await api.post<ContactNameDto>(`/api/projects/${task.projectId}/contact-names`, { opId: newOpId(), id: newUuid(), name: name.trim(), areaId });
      addContactName(task.projectId, c);
      pick(c.id);
      setName('');
      setAdding(false);
    } catch (err) {
      toast((err as Error).message, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  if (adding)
    return (
      <div className="space-y-2">
        <form onSubmit={add} className="flex gap-2" data-contact-new={f.id}>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('fields.contactName')} aria-label={t('fields.contactName')} maxLength={200} />
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            {similar.length ? t('fields.contactCreateAnyway') : t('fields.contactAdd')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
            {t('common.cancel')}
          </Button>
        </form>
        {similar.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status" data-contact-similar="">
            <span className="text-zinc-500">{t('fields.contactSimilar')}</span>
            {similar.map((c) => (
              <Button
                key={c.id}
                type="button"
                variant="secondary"
                className="min-h-9 px-2 py-1"
                onClick={() => {
                  pick(c.id);
                  setName('');
                  setAdding(false);
                }}
              >
                {c.name}
              </Button>
            ))}
          </div>
        )}
      </div>
    );
  const current = multiple ? '' : (ids[0] ?? '');
  const full = multiple && ids.length >= FIELD_PERSONS_MAX;
  const select = (
    <Select className="w-full" value={current} disabled={full} onChange={(e) => (e.target.value === '__new' ? setAdding(true) : pick(e.target.value))} data-contact-field={f.id}>
      <option value="">{full ? t('fields.personsMax', { n: FIELD_PERSONS_MAX }) : multiple ? t('fields.personAdd') : t('fields.empty')}</option>
      {current && !known.some((c) => c.id === current) && !members.some((m) => m.userId === current) && <option value={current}>{contacts ? t('fields.contactUnknown') : t('fields.formerMember')}</option>}
      {people && (
        <optgroup label={t('fields.source.members')}>
          {members
            .filter((m) => !multiple || !ids.includes(m.userId))
            .map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
        </optgroup>
      )}
      {contacts && (
        <optgroup label={t('fields.source.contacts')}>
          {known
            .filter((c) => !multiple || !ids.includes(c.id))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          <option value="__new">{t('fields.contactNew')}</option>
        </optgroup>
      )}
    </Select>
  );
  if (!multiple) return select;
  return (
    <div className="space-y-2" data-person-multi={f.id}>
      {ids.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {ids.map((id) => {
            const label = members.find((m) => m.userId === id)?.name ?? known.find((c) => c.id === id)?.name ?? (contacts ? t('fields.contactUnknown') : t('fields.formerMember'));
            return (
              <li key={id} className="flex items-center gap-1 rounded-full bg-zinc-100 py-0.5 pr-1 pl-3 text-sm dark:bg-zinc-800" data-person-chip={id}>
                {label}
                <button type="button" className="grid size-7 place-items-center rounded-full hover:bg-zinc-200 dark:hover:bg-zinc-700" aria-label={t('fields.personRemove', { name: label })} onClick={() => drop(id)}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {select}
    </div>
  );
}

/** ADR 0239: Feldart „Termin“ – Verweis auf einen Termin des Projekts; Datum und Titel wandern mit */
function EventInput({ field: f, task, value, save }: { field: CustomFieldDto; task: TaskDto; value: FieldValue | undefined; save: (v: FieldValue | null) => void }) {
  const q = useProjectEvents(task.projectId);
  // ADR 0240: welche Termine schon ein Thema haben – „vergeben“ an anderen Aufgaben
  const usage = useQuery({
    queryKey: ['p', task.projectId, 'field-usage', f.id],
    queryFn: () => api.get<{ items: { eventId: string; taskId: string; title: string; done: boolean }[] }>(`/api/fields/${f.id}/event-usage`),
    staleTime: 10_000,
  });
  const taken = new Map<string, string[]>();
  for (const u of usage.data?.items ?? []) if (u.taskId !== task.id) taken.set(u.eventId, [...(taken.get(u.eventId) ?? []), u.title]);
  const short = (x: string) => (x.length > 40 ? `${x.slice(0, 39)}…` : x);
  const current = typeof value === 'string' ? value : '';
  const items = (q.data?.items ?? [])
    .filter((e) => e.state !== 'cancelled' || e.id === current)
    .sort((a, b) => (a.startDay ?? '9999') .localeCompare(b.startDay ?? '9999') || a.title.localeCompare(b.title, locale));
  return (
    <Select
      className="w-full"
      value={current}
      onChange={(e) => save(e.target.value || null)}
      data-event-field={f.id}
    >
      <option value="">{q.isPending ? t('common.loading') : t('fields.empty')}</option>
      {current && q.data && !items.some((e) => e.id === current) && <option value={current}>{t('fields.eventUnknown')}</option>}
      {items.map((e) => {
        const other = taken.get(e.id);
        return (
          <option key={e.id} value={e.id} data-taken={other ? '' : undefined}>
            {other ? `${eventLabel(e)} – ${t('fields.eventTaken', { title: short(other.join(', ')) })}` : eventLabel(e)}
          </option>
        );
      })}
    </Select>
  );
}

/** Datumsfeld: Tag aus einem Termin des Projekts übernehmen (ADR 0238) */
function EventDatePicker({ projectId, onPick }: { projectId: string; onPick: (day: string) => void }) {
  const [open, setOpen] = useState(false);
  const q = useProjectEvents(projectId, open);
  const items = (q.data?.items ?? []).filter((e) => e.startDay && e.state !== 'cancelled').sort((a, b) => (a.startDay! < b.startDay! ? -1 : 1));
  if (!open)
    return (
      <Button type="button" variant="ghost" className="shrink-0 px-2" onClick={() => setOpen(true)} title={t('fields.fromEvent')} aria-label={t('fields.fromEvent')} data-date-from-event="">
        <CalendarDays className="size-4" aria-hidden />
      </Button>
    );
  return (
    <Select
      autoFocus
      className="w-full"
      value=""
      aria-label={t('fields.fromEvent')}
      onChange={(e) => {
        if (e.target.value) onPick(e.target.value);
        setOpen(false);
      }}
      onBlur={() => setOpen(false)}
    >
      <option value="">{q.isPending ? t('common.loading') : t('fields.fromEvent')}</option>
      {items.map((e) => (
        <option key={e.id} value={e.startDay!}>
          {`${formatDate(`${e.startDay}T12:00:00`)} · ${e.title}`}
        </option>
      ))}
    </Select>
  );
}

/** Eingabe je Art in den Details einer Aufgabe */
export function TaskFields({ task, snapshot }: { task: TaskDto; snapshot: ProjectSnapshotDto }) {
  if (!snapshot.fields.length) return null;
  return (
    <section aria-label={t('fields.title')} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {snapshot.fields.filter(f => !f.listIds || f.listIds.includes(task.listId) || task.fields[f.id] !== undefined).map((f) => (
        <FieldInput key={f.id} field={f} task={task} members={snapshot.members} areaId={snapshot.lists.find((l) => l.id === task.listId)?.areaId ?? null} eventsOn={snapshot.project.tools.includes('events')} />
      ))}
    </section>
  );
}

const inputCls = 'min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900';

function FieldInput({ field: f, task, members, areaId, eventsOn }: { field: CustomFieldDto; task: TaskDto; members: ProjectMemberDto[]; areaId: string | null; eventsOn: boolean }) {
  const value = task.fields[f.id];
  const save = (v: FieldValue | null) => {
    if (JSON.stringify(v ?? undefined) === JSON.stringify(value)) return;
    void setFieldValues(task, { [f.id]: v });
  };
  if (f.kind === 'checkbox') {
    return (
      <label className="flex min-h-11 items-center gap-3 self-end">
        <input type="checkbox" checked={value === true} onChange={(e) => save(e.target.checked)} className="size-5 accent-[var(--color-accent)]" />
        <span className="text-sm font-medium">{f.name}</span>
      </label>
    );
  }
  let control;
  switch (f.kind) {
    case 'select':
      control = (
        <Select className="w-full" value={typeof value === 'string' ? value : ''} onChange={(e) => save(e.target.value || null)}>
          <option value="">{t('fields.empty')}</option>
          {f.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      );
      break;
    case 'person':
      control = <PersonInput field={f} task={task} value={value} save={save} members={members} areaId={areaId} />;
      break;
    case 'event':
      control = <EventInput field={f} task={task} value={value} save={save} />;
      break;
    case 'date':
      control = (
        <div className="flex gap-2">
        <input
          type="date"
          min="1900-01-01"
          max="2999-12-31"
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => {
            const v = e.target.value || null;
            if (v && !/^(19|2\d)\d{2}-\d{2}-\d{2}$/.test(v)) return;
            save(v);
          }}
          className={inputCls}
        />
        {eventsOn && <EventDatePicker projectId={task.projectId} onPick={(d) => save(d)} />}
        </div>
      );
      break;
    case 'number':
      control = (
        <Input
          key={`${task.id}-${String(value)}`}
          inputMode="decimal"
          defaultValue={typeof value === 'number' ? decimalText(value) : ''}
          onBlur={(e) => {
            const raw = e.target.value.trim().replace(/\s/g, '');
            if (!raw) return save(null);
            const n = parseDecimal(raw) ?? NaN;
            if (!Number.isFinite(n) || Math.abs(n) >= 1e12) {
              e.target.value = typeof value === 'number' ? decimalText(value) : '';
              return;
            }
            save(n);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      );
      break;
    default:
      control = (
        <Input
          key={`${task.id}-${String(value)}`}
          defaultValue={typeof value === 'string' ? value : ''}
          maxLength={2000}
          onBlur={(e) => save(e.target.value.trim() || null)}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      );
  }
  if (f.kind === 'person' && f.multiple)
    return (
      <div role="group" aria-label={f.name} className="block min-w-0 space-y-2">
        <span className="block truncate text-sm font-medium">{f.name}</span>
        {control}
      </div>
    );
  return (
    <label className="block min-w-0 space-y-2">
      <span className="block truncate text-sm font-medium">{f.name}</span>
      {control}
    </label>
  );
}

/* ---------- Felder verwalten ---------- */

/** ADR 0238: Quelle eines Personenfelds; Personen ohne Konto brauchen das Werkzeug Personen */
function SourceSelect({ value, onChange, peopleOn }: { value: PersonSource; onChange: (v: PersonSource) => void; peopleOn: boolean }) {
  return (
    <Select aria-label={t('fields.source')} value={value} onChange={(e) => onChange(e.target.value as PersonSource)} title={peopleOn ? undefined : t('fields.sourceNeedsPeople')} data-field-source="">
      {PERSON_SOURCES.map((s) => (
        <option key={s} value={s} disabled={s !== 'members' && !peopleOn}>
          {t(`fields.source.${s}` as MessageKey)}
          {s !== 'members' && !peopleOn ? ` (${t('fields.sourceNeedsPeopleShort')})` : ''}
        </option>
      ))}
    </Select>
  );
}

const slug = () => newOpId().slice(0, 8);

export function FieldsDialog({ open, onClose, snapshot, listId }: { open: boolean; onClose: () => void; snapshot: ProjectSnapshotDto; listId?: string }) {
  const pid = snapshot.project.id;
  const fields = snapshot.fields.filter(f => !listId || !f.listIds || f.listIds.includes(listId));
  const [name, setName] = useState('');
  const [kind, setKind] = useState<FieldKind>('text');
  // ADR 0238: Personenfeld – woher die Auswahl kommt
  const [source, setSource] = useState<PersonSource>('members');
  const peopleOn = snapshot.project.tools.includes('people');
  const eventsOn = snapshot.project.tools.includes('events');
  const [multiple, setMultiple] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<CustomFieldDto | null>(null);
  const taken = fields.some((f) => f.name.toLowerCase() === name.trim().toLowerCase());

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || taken) return;
    setBusy(true);
    try {
      await createField(pid, name.trim(), kind, [], listId ? [listId] : null, kind === 'person' && source !== 'members' ? source : undefined, { multiple: kind === 'person' && multiple });
      setName('');
    } catch {
      /* Hinweis kommt vom Ausgangskorb */
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={t('fields.title')}>
      <p className="mb-4 text-sm text-zinc-500">{t('fields.intro')}</p>
      {fields.length > 0 && (
        <ul className="mb-6 space-y-4">
          {fields.map((f, i) => (
            <li key={f.id} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <Input
                  key={`${f.id}-${f.name}`}
                  defaultValue={f.name}
                  maxLength={40}
                  aria-label={t('fields.nameOf', { name: f.name })}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== f.name && !fields.some((x) => x.id !== f.id && x.name.toLowerCase() === v.toLowerCase())) updateField(pid, f, { name: v });
                    else e.target.value = f.name;
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                />
                <span className="shrink-0 text-xs text-zinc-500">{kindName(f.kind)}</span>
                <Button variant="ghost" className="px-2" aria-label={t('fields.up', { name: f.name })} disabled={i === 0} onClick={() => updateField(pid, f, { afterId: i > 1 ? fields[i - 2]!.id : null })}>
                  <ArrowUp className="size-4" aria-hidden />
                </Button>
                <Button variant="ghost" className="px-2" aria-label={t('fields.down', { name: f.name })} disabled={i === fields.length - 1} onClick={() => updateField(pid, f, { afterId: fields[i + 1]!.id })}>
                  <ArrowDown className="size-4" aria-hidden />
                </Button>
                <Button variant="danger" className="px-2" aria-label={t('fields.deleteOf', { name: f.name })} onClick={() => setRemoving(f)}>
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
              <details className="text-sm"><summary className="min-h-11 cursor-pointer py-2">{t('fields.scope')}</summary>
                <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!f.listIds} onChange={e => updateField(pid, f, { listIds: e.target.checked ? null : [listId ?? snapshot.lists[0]!.id] })} />{t('fields.allLists')}</label>
                {f.listIds && snapshot.lists.map(l => <label key={l.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={f.listIds!.includes(l.id)} disabled={f.listIds!.length === 1 && f.listIds!.includes(l.id)} onChange={e => updateField(pid, f, { listIds: e.target.checked ? [...f.listIds!, l.id] : f.listIds!.filter(id => id !== l.id) })} />{l.name ?? t('list.default')}</label>)}
              </details>
              {f.kind === 'select' && <OptionsEditor projectId={pid} field={f} />}
              {f.kind === 'person' && (
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  <span>{t('fields.source')}</span>
                  <SourceSelect value={f.source ?? 'members'} onChange={(v) => updateField(pid, f, { source: v })} peopleOn={peopleOn} />
                </label>
              )}
              <div className="flex flex-wrap gap-x-4 text-sm">
                {f.kind === 'person' && (
                  <label className="flex min-h-11 items-center gap-2" title={t('fields.multipleHint')}>
                    <input type="checkbox" checked={!!f.multiple} onChange={(e) => updateField(pid, f, { multiple: e.target.checked })} data-field-multiple={f.id} />
                    {t('fields.multiple')}
                  </label>
                )}
                <label className="flex min-h-11 items-center gap-2" title={t('fields.showOnCardHint')}>
                  <input type="checkbox" checked={!!f.showOnCard} onChange={(e) => updateField(pid, f, { showOnCard: e.target.checked })} data-field-card={f.id} />
                  {t('fields.showOnCard')}
                </label>
              </div>
            </li>
          ))}
        </ul>
      )}
      {fields.length < FIELDS_MAX ? (
        <form onSubmit={add} className="space-y-2">
          <p className="text-sm font-medium">{t('fields.add')}</p>
          <div className="flex flex-wrap gap-2">
            <Input className="min-w-40 flex-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={t('fields.namePlaceholder')} aria-label={t('fields.newName')} />
            <Select aria-label={t('fields.kind')} value={kind} onChange={(e) => setKind(e.target.value as FieldKind)}>
              {FIELD_KINDS.map((k) => (
                <option key={k} value={k} disabled={k === 'event' && !eventsOn} title={k === 'event' && !eventsOn ? t('fields.eventNeedsTool') : undefined}>
                  {kindName(k)}
                </option>
              ))}
            </Select>
            {kind === 'person' && <SourceSelect value={source} onChange={setSource} peopleOn={peopleOn} />}
            {kind === 'person' && (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
                {t('fields.multiple')}
              </label>
            )}
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || taken}>
              <Plus className="size-4" aria-hidden /> {t('fields.create')}
            </Button>
          </div>
          {taken && <p className="text-xs text-red-700 dark:text-red-400">{t('fields.taken')}</p>}
        </form>
      ) : (
        <p className="text-sm text-zinc-500">{t('fields.max', { n: FIELDS_MAX })}</p>
      )}
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={t('fields.deleteTitle', { name: removing?.name ?? '' })}
        confirm={t('fields.delete')}
        danger
        onConfirm={() => removing && deleteField(pid, removing)}
      >
        <p>{t('fields.deleteText')}</p>
      </ConfirmDialog>
    </Sheet>
  );
}

/** Auswahlwerte: umbenennen, Farbe, entfernen (verschwindet aus den Aufgaben), neue per Enter */
function OptionsEditor({ projectId, field }: { projectId: string; field: CustomFieldDto }) {
  const [draft, setDraft] = useState('');
  const save = (options: FieldOptionDto[]) => updateField(projectId, field, { options });
  const add = () => {
    const name = draft.trim();
    if (!name || field.options.some((o) => o.name.toLowerCase() === name.toLowerCase())) return;
    const used = new Map<string, number>();
    for (const o of field.options) used.set(o.color, (used.get(o.color) ?? 0) + 1);
    const color = [...LABEL_COLORS].sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0))[0]!;
    save([...field.options, { id: slug(), name, color }]);
    setDraft('');
  };
  return (
    <div className="space-y-2 pl-1">
      {!field.options.length && <p className="text-xs text-zinc-500">{t('fields.noOptions')}</p>}
      <ul className="space-y-2">
        {field.options.map((o) => (
          <li key={o.id} className="flex items-center gap-2">
            <ColorDot color={o.color} className="size-3" />
            <Input
              key={`${o.id}-${o.name}`}
              defaultValue={o.name}
              maxLength={40}
              aria-label={t('fields.optionNameOf', { name: o.name })}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== o.name) save(field.options.map((x) => (x.id === o.id ? { ...x, name: v } : x)));
                else e.target.value = o.name;
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <ColorButton
              label={t('labels.colorOf', { name: o.name })}
              value={o.color}
              palette={labelSwatches()}
              mark={<ColorDot color={o.color} className="size-4" />}
              preview={(v) => {
                const c = chipStyle(normalizeColor(v ?? '') ?? o.color);
                return (
                  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${c.className}`} style={c.style}>
                    {o.name}
                  </span>
                );
              }}
              onSave={(v) => {
                const c = v ? normalizeColor(v) : null;
                if (c && c !== o.color) save(field.options.map((x) => (x.id === o.id ? { ...x, color: c } : x)));
              }}
              data-option-color-button={o.name}
            />
            <Button variant="ghost" className="px-2" aria-label={t('fields.optionDeleteOf', { name: o.name })} onClick={() => save(field.options.filter((x) => x.id !== o.id))}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {field.options.length < FIELD_OPTIONS_MAX && (
        <Input
          value={draft}
          maxLength={40}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t('fields.optionAdd')}
          aria-label={t('fields.optionAddTo', { name: field.name })}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            add();
          }}
          onBlur={add}
        />
      )}
    </div>
  );
}
