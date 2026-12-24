import '../../i18n/deLazy.js';
import { createContext, useContext, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CustomFieldDto, EventListDto, FieldValue, ProjectEventDto, ProjectMemberDto, TaskDto } from '@werft/contracts';
import { formatDate, t, locale } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { chipStyle, ColorDot } from './Labels.js';
import { useContactName } from './contactNames.js';

/** Anzeige eigener Felder (Tabelle, Karten, Export) – ohne die Eingabe- und Verwaltungsteile aus Fields.tsx */

const numberFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });

/** ADR 0239: Personenfeld – Liste der IDs (eine oder mehrere) */
export const personIds = (v: FieldValue | undefined): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);

/** ADR 0239: Beschriftung eines Termins „TT.MM.JJJJ · Titel“ */
export function eventLabel(e: Pick<ProjectEventDto, 'title' | 'startDay' | 'state'>): string {
  const day = e.startDay ? formatDate(`${e.startDay}T12:00:00`) : t('fields.eventNoDate');
  return `${day} · ${e.title}${e.state === 'cancelled' ? ` (${t('fields.eventCancelled')})` : ''}`;
}

export const eventsKey = (projectId: string) => ['p', projectId, 'events', 'list'] as const;
export function useProjectEvents(projectId: string, enabled = true) {
  return useQuery({ queryKey: eventsKey(projectId), queryFn: () => api.get<EventListDto>(`/api/projects/${projectId}/events`), enabled, staleTime: 30_000 });
}
/** ID → Beschriftung (Export, Tabelle) */
export function eventLabels(list: EventListDto | undefined): Map<string, string> {
  return new Map((list?.items ?? []).map((e) => [e.id, eventLabel(e)]));
}

/** Wert als Text (Tabelle, Verlauf, Vorlesen, Export); `contacts`: Namen für Kontaktfelder (ADR 0238), `events`: Termine (ADR 0239) */
export function fieldText(f: CustomFieldDto, v: FieldValue | undefined, members: ProjectMemberDto[], contacts?: ReadonlyMap<string, string>, events?: ReadonlyMap<string, string>): string {
  if (v === undefined || v === null) return '';
  switch (f.kind) {
    case 'number':
      return typeof v === 'number' ? numberFormat.format(v) : String(v);
    case 'date':
      return formatDate(`${String(v)}T12:00:00`);
    case 'select':
      return f.options.find((o) => o.id === v)?.name ?? '';
    case 'person':
      // ADR 0238: Mitglied oder Person ohne Konto (Kontakt); ADR 0239: auch mehrere
      return personIds(v)
        .map((id) => members.find((m) => m.userId === id)?.name ?? contacts?.get(id) ?? (f.source ? t('fields.contactUnknown') : t('fields.formerMember')))
        .join(', ');
    case 'event':
      return events?.get(String(v)) ?? t('fields.eventUnknown');
    case 'checkbox':
      return v === true ? t('fields.yes') : '';
    default:
      return String(v);
  }
}

/** Anzeige eines Werts (Auswahl als farbiger Chip) */
export function FieldValueView({ field, value, members, projectId }: { field: CustomFieldDto; value: FieldValue | undefined; members: ProjectMemberDto[]; projectId?: string }) {
  if (value === undefined) return null;
  if (field.kind === 'person' && projectId) {
    const ids = personIds(value);
    return (
      <span data-person-value={ids.join(',')}>
        {ids.map((id, i) => (
          <span key={id}>
            {i > 0 && ', '}
            <PersonName projectId={projectId} id={id} field={field} members={members} />
          </span>
        ))}
      </span>
    );
  }
  if (field.kind === 'event' && projectId) return <EventName projectId={projectId} id={String(value)} />;
  if (field.kind === 'select') {
    const o = field.options.find((x) => x.id === value);
    if (!o) return null;
    const c = chipStyle(o.color);
    return (
      <span className={`inline-block max-w-full truncate rounded-full px-2 py-0.5 text-xs font-medium ${c.className}`} style={c.style} data-option-color={o.color}>
        {o.name}
      </span>
    );
  }
  return <span className={field.kind === 'number' ? 'tabular-nums' : ''}>{fieldText(field, value, members)}</span>;
}

function PersonName({ projectId, id, field, members }: { projectId: string; id: string; field: CustomFieldDto; members: ProjectMemberDto[] }) {
  const m = members.find((x) => x.userId === id);
  if (m) return <>{m.name}</>;
  if (field.source) return <ContactName projectId={projectId} id={id} />;
  return <>{t('fields.formerMember')}</>;
}

function ContactName({ projectId, id }: { projectId: string; id: string }) {
  const name = useContactName(projectId, id);
  return <span data-contact-value={id}>{name ?? t('fields.contactUnknown')}</span>;
}

function EventName({ projectId, id }: { projectId: string; id: string }) {
  const q = useProjectEvents(projectId);
  const e = q.data?.items.find((x) => x.id === id);
  return <span data-event-value={id}>{e ? eventLabel(e) : q.isPending ? '…' : t('fields.eventUnknown')}</span>;
}


/** ADR 0239: Felder mit „Auf Karten zeigen“ – vom Projekt bereitgestellt, von Karten und Zeilen gelesen */
export const CardFieldsContext = createContext<{ fields: CustomFieldDto[]; members: ProjectMemberDto[] } | null>(null);

/** Name und Wert je Feld als ruhige Chips; leere Felder zeigen nichts (Regel R2) */
export function CardFields({ task, className = '', lead }: { task: TaskDto; className?: string; lead?: ReactNode }) {
  const c = useContext(CardFieldsContext);
  const shown = c?.fields.filter((f) => task.fields[f.id] !== undefined) ?? [];
  if (!c || !shown.length) return null;
  const chips = (
    <span className={`flex min-w-0 flex-wrap gap-1 text-xs ${lead ? '' : className}`} data-card-fields="">
      {shown.map((f) => (
        <span key={f.id} className="inline-flex max-w-full min-w-0 items-baseline gap-1 rounded-md bg-zinc-100 px-2 py-0.5 dark:bg-zinc-800/70" data-card-field={f.id}>
          {f.kind === 'checkbox' ? (
            <span className="truncate font-medium text-zinc-700 dark:text-zinc-200">{f.name}</span>
          ) : (
            <>
              <span className="shrink-0 text-zinc-500 dark:text-zinc-400">{f.name}</span>
              <span className="min-w-0 truncate font-medium text-zinc-700 dark:text-zinc-200">
                {/* Auswahl ohne zweiten Chip im Chip: Farbpunkt und Name */}
                {f.kind === 'select' ? <SelectValue field={f} value={task.fields[f.id]} /> : <FieldValueView field={f} value={task.fields[f.id]} members={c.members} projectId={task.projectId} />}
              </span>
            </>
          )}
        </span>
      ))}
    </span>
  );
  if (!lead) return chips;
  return (
    <div className={`flex gap-1 ${className}`}>
      {lead}
      {chips}
    </div>
  );
}

function SelectValue({ field, value }: { field: CustomFieldDto; value: FieldValue | undefined }) {
  const o = field.options.find((x) => x.id === value);
  if (!o) return null;
  return (
    <span className="inline-flex items-center gap-1" data-option-color={o.color}>
      <ColorDot color={o.color} className="size-2" />
      {o.name}
    </span>
  );
}
