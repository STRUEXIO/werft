import { useContentDrag } from '../areas/ContentAreaDrag.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import '../../i18n/deLazy.js';
import { useState, type MouseEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Building2, CalendarClock, ChevronDown, Globe, Mail, MapPin, MessageCircle, Phone, Smartphone, Tags } from 'lucide-react';
import type { ContactDto, ProjectSnapshotDto, RegistrationDto, TaskContactDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { copyText } from '../../platform/clipboard.js';
import { Avatar, hueOf, initialsOf } from '../../ui/ViewSwitch.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { Linked } from '../project/Linked.js';

/**
 * ADR 0250: Personen als Karten (großes Foto oder farbige Initialen) oder kompakte Zeilen mit aufklappbaren Details.
 * Kontaktsymbole kopieren mit einem Klick; mit Strg/⌘ (oder Mittelklick) wird direkt angerufen, gemailt oder geöffnet.
 */
type Way = { kind: 'email' | 'phone' | 'mobile' | 'website' | 'address' | 'extra'; value: string; label: string; href: string | null; Icon: typeof Mail };

/** what the contact symbols need – contacts and providers alike */
export type WaysSource = Pick<ContactDto, 'email' | 'phone' | 'website' | 'address'> & Partial<Pick<ContactDto, 'mobile' | 'extraLabel' | 'extraValue'>>;

export function waysOf(c: WaysSource): Way[] {
  const w: Way[] = [];
  if (c.email) w.push({ kind: 'email', value: c.email, label: t('people.f.email'), href: `mailto:${c.email}`, Icon: Mail });
  if (c.phone) w.push({ kind: 'phone', value: c.phone, label: t('people.f.phone'), href: `tel:${c.phone.replace(/[^\d+]/g, '')}`, Icon: Phone });
  if (c.mobile) w.push({ kind: 'mobile', value: c.mobile, label: t('people.f.mobile'), href: `tel:${c.mobile.replace(/[^\d+]/g, '')}`, Icon: Smartphone });
  if (c.website) w.push({ kind: 'website', value: c.website, label: t('people.f.website'), href: c.website, Icon: Globe });
  if (c.address) w.push({ kind: 'address', value: c.address, label: t('people.f.address'), href: null, Icon: MapPin });
  if (c.extraValue) w.push({ kind: 'extra', value: c.extraValue, label: c.extraLabel || t('people.f.extra'), href: null, Icon: MessageCircle });
  return w;
}

async function copy(text: string, label: string) {
  // ADR 0251: mit Ersatzweg für iOS und unsichere Kontexte
  if (await copyText(text)) toast(t('people.copied', { what: label }), { kind: 'success' });
  else toast(text);
}

export function ContactWays({ contact, max = 6, className = '' }: { contact: WaysSource; max?: number; className?: string }) {
  const ways = waysOf(contact).slice(0, max);
  if (!ways.length) return null;
  const act = (e: MouseEvent, w: Way) => {
    e.stopPropagation();
    const direct = e.metaKey || e.ctrlKey || e.button === 1;
    if (w.href && (direct || w.kind === 'website')) {
      if (w.kind === 'website') window.open(w.href, '_blank', 'noopener,noreferrer');
      else window.location.href = w.href;
    } else void copy(w.value, w.label);
  };
  return (
    <span className={`flex items-center gap-0.5 ${className}`} data-contact-ways="">
      {ways.map((w) => {
        const hint = w.kind === 'website' ? t('people.wayOpen', { value: w.value }) : w.href ? t('people.wayCopyOrOpen', { what: w.label, value: w.value }) : t('people.wayCopy', { what: w.label, value: w.value });
        return (
          <button
            key={w.kind}
            type="button"
            onClick={(e) => act(e, w)}
            onAuxClick={(e) => act(e, w)}
            title={hint}
            aria-label={hint}
            className="grid size-9 place-items-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-[var(--color-accent-text)] dark:hover:bg-zinc-800"
            data-way={w.kind}
          >
            <w.Icon className="size-4" aria-hidden />
          </button>
        );
      })}
    </span>
  );
}

/** Rollen je Kontakt aus den Beteiligungen an Aufgaben: Rolle → Zahl der Aufgaben */
export function rolesOf(items: TaskContactDto[], contactId: string) {
  const m = new Map<string, number>();
  for (const i of items) if (i.contactId === contactId) for (const r of i.roles) m.set(r, (m.get(r) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

export function ContactCard({ contact: c, roles, onOpen }: { contact: ContactDto; roles: [string, number][]; onOpen: () => void }) {
  const drag = useContentDrag({kind:'contact',projectId:c.projectId,item:c});
  const h = hueOf(c.name);
  return (
    <li onDragStart={e => e.preventDefault()} ref={drag.setNodeRef} className="group relative flex flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md motion-reduce:transform-none dark:border-zinc-800 dark:bg-zinc-950" data-contact-card={c.id}>
      <button type="button" {...drag.listeners} onClick={onOpen} className="flex flex-1 flex-col text-left" data-contact={c.id} {...stepAttrs('contact', c.id)}>
        <span className="relative block aspect-[4/3] w-full overflow-hidden" style={c.photoUrl ? undefined : { background: `linear-gradient(135deg, hsl(${h} 70% 88%), hsl(${(h + 40) % 360} 60% 78%))` }}>
          {c.photoUrl ? (
            <img draggable={false} src={c.photoUrl} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transform-none" />
          ) : (
            <span className="grid size-full place-items-center text-5xl font-semibold tracking-tight" style={{ color: `hsl(${h} 45% 30%)` }} aria-hidden data-initials="">
              {initialsOf(c.name)}
            </span>
          )}
          {c.registrations > 0 && (
            <span className="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-zinc-800 shadow-sm dark:bg-zinc-900/90 dark:text-zinc-100">
              <CalendarClock className="size-3" aria-hidden /> {c.registrations}
            </span>
          )}
        </span>
        <span className="block space-y-1 px-3 pt-3">
          <span className="block truncate font-semibold group-hover:underline">{c.name}</span>
          <span className="block truncate text-xs text-zinc-500">{[c.functionLabel, c.organization].filter(Boolean).join(' · ') || ' '}</span>
          {c.provider && (
            <span className="flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400" data-contact-provider-chip="">
              <Building2 className="size-3" aria-hidden /> {t('people.kind.provider')}
              {c.provider.trade ? ` · ${c.provider.trade}` : ''}
            </span>
          )}
          {roles.length > 0 && (
            <span className="flex flex-wrap gap-1 pt-1">
              {roles.slice(0, 2).map(([r, n]) => (
                <span key={r} className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {r}
                  {n > 1 ? ` ×${n}` : ''}
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
      <span className="flex min-h-11 items-center justify-between gap-2 px-2 pb-2">
        <ContactWays contact={c} max={4} />
        <AreaOriginChip areaId={c.areaId} className="max-w-28" /><ContentInlineMenu content={{kind:'contact',projectId:c.projectId,item:c}} />
      </span>
    </li>
  );
}

type Registration = RegistrationDto & { eventTitle: string; eventDay: string | null };

export function ContactRow({ pid, contact: c, roles, snapshot, onOpen, onOpenTask, onOpenEvent }: { pid: string; contact: ContactDto; roles: [string, number][]; snapshot: ProjectSnapshotDto; onOpen: () => void; onOpenTask?: (id: string) => void; onOpenEvent: (id: string) => void }) {
  const drag = useContentDrag({kind:'contact',projectId:pid,item:c});
  const [open, setOpen] = useState(false);
  const tasks = roles.reduce((s, [, n]) => s + n, 0);
  return (
    <li onDragStart={e => e.preventDefault()} ref={drag.setNodeRef} className="min-w-0" data-contact-row={c.id} data-open={open || undefined}>
      <div className="flex min-w-0 items-center gap-1 pr-2 hover:bg-zinc-50 dark:hover:bg-zinc-900">
        <button type="button" {...drag.listeners} onClick={onOpen} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2 pl-3 text-left" data-contact={c.id} {...stepAttrs('contact', c.id)}>
          <Avatar name={c.name} src={c.photoUrl} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{c.name}</span>
            <span className="block truncate text-xs text-zinc-500">{[c.functionLabel, c.organization].filter(Boolean).join(' · ') || c.email || ' '}</span>
          </span>
        </button>
        <span className="hidden shrink-0 items-center gap-3 text-xs text-zinc-500 md:flex">
          {c.provider && (
            <span className="flex items-center gap-1" title={c.provider.name} data-contact-provider-chip="">
              <Building2 className="size-3" aria-hidden /> {t('people.kind.provider')}
            </span>
          )}
          {tasks > 0 && (
            <span className="flex items-center gap-1" title={t('people.taskCount', { n: tasks })}>
              <Tags className="size-3" aria-hidden /> {tasks}
            </span>
          )}
          {c.registrations > 0 && (
            <span className="flex items-center gap-1" title={t('people.regCount', { n: c.registrations })}>
              <CalendarClock className="size-3" aria-hidden /> {c.registrations}
            </span>
          )}
        </span>
        <ContentInlineMenu content={{kind:'contact',projectId:pid,item:c}} />
        <ContactWays contact={c} max={3} className="hidden sm:flex" />
        <AreaOriginChip areaId={c.areaId} className="hidden max-w-32 lg:inline-flex" />
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t(open ? 'people.lessDetails' : 'people.moreDetails')} title={t(open ? 'people.lessDetails' : 'people.moreDetails')} className="grid size-9 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" data-contact-expand="">
          <ChevronDown className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </div>
      {open && <RowDetails pid={pid} contact={c} roles={roles} snapshot={snapshot} onOpenTask={onOpenTask} onOpenEvent={onOpenEvent} />}
    </li>
  );
}

function RowDetails({ pid, contact: c, roles, snapshot, onOpenTask, onOpenEvent }: { pid: string; contact: ContactDto; roles: [string, number][]; snapshot: ProjectSnapshotDto; onOpenTask?: (id: string) => void; onOpenEvent: (id: string) => void }) {
  const q = useQuery({ queryKey: ['p', pid, 'people', 'one', c.id], queryFn: () => api.get<{ contact: ContactDto; items: Registration[] }>(`/api/projects/${pid}/people/${c.id}`), retry: false });
  const ways = waysOf(c);
  const head = 'mb-1 text-[11px] font-medium tracking-wide text-zinc-500 uppercase';
  return (
    <div className="grid gap-4 border-t border-zinc-100 bg-zinc-50/60 px-4 py-3 text-sm sm:grid-cols-2 lg:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-900/40" data-contact-details="">
      <div className="min-w-0">
        <p className={head}>{t('people.sec.reach')}</p>
        {ways.length === 0 ? (
          <p className="text-zinc-500">{t('people.noWays')}</p>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {ways.map((w) => (
              <div key={w.kind} className="contents">
                <dt className="text-zinc-500">{w.label}</dt>
                <dd className="min-w-0 break-words">{w.href ? <a href={w.href} target={w.kind === 'website' ? '_blank' : undefined} rel="noreferrer" className="hover:underline">{w.value}</a> : <span className="whitespace-pre-wrap">{w.value}</span>}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="min-w-0 space-y-3">
        <div>
          <p className={head}>{t('people.roles')}</p>
          {roles.length === 0 ? (
            <p className="text-zinc-500">{t('people.noRoles')}</p>
          ) : (
            <ul className="flex flex-wrap gap-1">
              {roles.map(([r, n]) => (
                <li key={r} className="rounded-full bg-white px-2 py-0.5 text-xs shadow-sm dark:bg-zinc-800">
                  {r} · {t('people.taskCount', { n })}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <p className={head}>{t('people.registrations')}</p>
          {!q.data ? (
            <p className="text-zinc-500">…</p>
          ) : q.data.items.length === 0 ? (
            <p className="text-zinc-500">{t('people.noRegistrations')}</p>
          ) : (
            <ul>
              {q.data.items.slice(0, 5).map((r) => (
                <li key={r.id}>
                  <button type="button" className="min-h-9 text-left hover:underline" onClick={() => onOpenEvent(r.eventId)}>
                    {r.eventTitle} · <span className="text-zinc-500">{t(`reg.state.${r.state}` as MessageKey)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="min-w-0 sm:col-span-2 lg:col-span-1">
        <p className={head}>{t('people.involvement')}</p>
        <Linked projectId={pid} self={{ kind: 'contact', id: c.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
      </div>
    </div>
  );
}

/* ---------- vCard 4.0 (RFC 6350) ---------- */

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** Zeilen über 75 Oktette falten (RFC 6350 3.2) – vereinfacht über Zeichen */
const fold = (line: string) => line.match(/.{1,74}/gu)?.join('\r\n ') ?? line;

export function vcardOf(c: ContactDto, photo?: string | null): string {
  const parts = c.name.trim().split(/\s+/);
  const family = parts.length > 1 ? parts[parts.length - 1]! : '';
  const given = parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0] ?? '';
  const l = ['BEGIN:VCARD', 'VERSION:4.0', `FN:${esc(c.name)}`, `N:${esc(family)};${esc(given)};;;`];
  if (c.organization) l.push(`ORG:${esc(c.organization)}`);
  if (c.functionLabel) l.push(`TITLE:${esc(c.functionLabel)}`);
  if (c.email) l.push(`EMAIL;TYPE=work:${esc(c.email)}`);
  if (c.phone) l.push(`TEL;TYPE=voice:${esc(c.phone)}`);
  if (c.mobile) l.push(`TEL;TYPE=cell:${esc(c.mobile)}`);
  if (c.website) l.push(`URL:${esc(c.website)}`);
  if (c.address) l.push(`ADR;LABEL="${c.address.replace(/"/g, "'").replace(/\n/g, '\\n')}":;;${esc(c.address.replace(/\n/g, ', '))};;;;`);
  if (c.extraValue) l.push(`NOTE:${esc(`${c.extraLabel || t('people.f.extra')}: ${c.extraValue}`)}`);
  if (c.note) l.push(`NOTE:${esc(c.note)}`);
  if (photo) l.push(`PHOTO:${photo}`);
  l.push('END:VCARD');
  return l.map(fold).join('\r\n');
}

async function photoData(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const blob = await r.blob();
    return await new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(typeof fr.result === 'string' ? fr.result : null);
      fr.onerror = () => res(null);
      fr.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function downloadVcards(contacts: ContactDto[], file: string) {
  const cards: string[] = [];
  for (const c of contacts) cards.push(vcardOf(c, c.photoUrl ? await photoData(c.photoUrl) : null));
  const blob = new Blob([cards.join('\r\n') + '\r\n'], { type: 'text/vcard;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${file.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'kontakte'}.vcf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
