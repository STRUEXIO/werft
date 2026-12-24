import { ContentAreaDrag, useContentDrag, ContentDragItem } from '../areas/ContentAreaDrag.js';
import { stepAttrs } from '../../ui/ListStepper.js';
import { useDetailFull } from '../../ui/detailMode.js';
import { ContentInlineMenu } from '../areas/ContentAreaMenuItem.js';
import { useBusinessAreaItems } from '../areas/businessAreaActions.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import '../../i18n/deLazy.js';
import { ProviderPicker, useProviderNames } from '../providers/ProviderPicker.js';
import { ExperienceForm } from '../providers/ProvidersPage.js';
import { ContactAccess } from './ContactAccess.js';
import { openViewExport, useExportSource } from '../../platform/viewExport.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { DetailHead } from '../../ui/DetailHead.js';
import { AreaPath } from '../areas/areaOrigin.js';
import { track } from '../../platform/saveStatus.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Building2, CalendarClock, CalendarPlus, ClipboardList, Contact as ContactIcon, Download, Link2, ListOrdered, Lock, Mail, Plus, Search, Star, Unlink, UserRound } from 'lucide-react';
import { Avatar, useViewMode, CardSwitch } from '../../ui/ViewSwitch.js';
import { FileDrop } from '../../ui/FileDrop.js';
import { useTaskContacts } from '../project/taskContacts.js';
import { ContactCard, ContactRow, ContactWays, downloadVcards, rolesOf, waysOf } from './PeopleCards.js';
import type { AreaDto, ContactCreatedDto, ContactDto, ContactUsesDto, PeopleAccessDto, ProjectEventDto, ProjectSnapshotDto, RegistrationDto } from '@werft/contracts';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice, Select } from '../../ui/ui.js';
import { Linked } from '../project/Linked.js';
import { takeReturn } from '../../platform/returnPath.js';

/**
 * Personen & Teilnahme (W6, ADR 0080): Kontakte des Projekts – keine Benutzerkonten, keine Mitgliederliste. Personendaten
 * nur mit gesondertem Recht (Leitung, freigeschaltete Mitglieder). Gleiche Adresse = Prüfhinweis, kein Zusammenführen.
 */
const key = (pid: string, ...rest: unknown[]) => ['p', pid, 'people', ...rest];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });

export function usePeopleAccess(pid: string, enabled = true) {
  return useQuery({ queryKey: key(pid, 'access'), queryFn: () => api.get<PeopleAccessDto>(`/api/projects/${pid}/people/access`), enabled });
}

export function PeopleView({ snapshot, areas, areaFilter, contactId, create, onOpenTask }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; contactId?: string; create?: boolean; onOpenTask?: (id: string) => void }) {
  const pid = snapshot.project.id;
  const navigate = useNavigate();
  const rights = useRights();
  const access = usePeopleAccess(pid);
  const [q, setQ] = useState('');
  // U04: „Kontakt anlegen“ aus einem leeren Anmeldebereich öffnet das Formular direkt (`?neu=1`)
  const [creating, setCreating] = useState(!!create);
  const [picking, setPicking] = useState(false);
  const [managing, setManaging] = useState(false);
  const allowed = !!access.data?.allowed;
  const list = useQuery({ queryKey: key(pid, 'list', q.trim()), queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${pid}/people${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`), enabled: allowed });
  const inArea = useBusinessAreaItems(pid, 'contact', list.data?.items ?? []).filter(c => areaMatcher(areas, areaFilter ?? 'alle')(c.areaId));
  // ADR 0351: Personen nach Rolle – Dienstleister (verbunden), Gäste und Teilnehmende (Anmeldungen), weitere
  const [kind, setKind] = useState<PeopleKind>('all');
  const directory = useProviderNames(pid, snapshot.project.role !== 'guest');
  const counts = { all: inArea.length, providers: inArea.filter((c) => kindOf(c) === 'providers').length, guests: inArea.filter((c) => kindOf(c) === 'guests').length, other: inArea.filter((c) => kindOf(c) === 'other').length };
  const items = kind === 'all' ? inArea : inArea.filter((c) => kindOf(c) === kind);
  const open = (id?: string) => void navigate({ to: '/p/$projectId/personen', params: { projectId: pid }, search: id ? { kontakt: id } : {} });
  const openEvent = (id: string) => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { termin: id } });
  // ADR 0250: Karten oder kompakte Zeilen, gemerkt je Person
  const [view, setView] = useViewMode('people');
  const involved = useTaskContacts(pid).items;
  // 0.201.0: „Ansicht exportieren“ – die angezeigten Kontakte (mit Suche), ersetzt den reinen CSV-Link
  useExportSource(list.data ? async () => {
    const areaScope = (await import('../export/taskExport.js')).areaScopeText(areas, areaFilter ?? 'alle');
    const withArea = areas.length > 0;
    const columns = [{ label: t('export.colName'), width: 28 }, { label: t('export.colFunction'), width: 22 }, { label: t('export.colOrg'), width: 26 }, { label: t('export.colEmail'), width: 30 }, { label: t('export.colPhone'), width: 18 }, ...(withArea ? [{ label: t('export.colArea'), width: 18 }] : []), { label: t('export.colRegistrations'), width: 10, align: 'right' as const }];
    const rows = items.map((c) => [c.name, c.functionLabel ?? '', c.organization ?? '', c.email ?? '', c.phone ?? '', ...(withArea ? [areas.find((a) => a.id === c.areaId)?.name ?? t('areas.general')] : []), c.registrations ? String(c.registrations) : '']);
    return { title: t('tools.people'), scope: [areaScope, q.trim() ? t('export.scopeSearch', { q: q.trim() }) : null].filter((x): x is string => !!x), columns, groups: [{ rows }], file: t('tools.people') };
  } : null);

  if (access.isLoading) return <ViewSkeleton kind="table" />;
  if (!allowed)
    return (
      <div className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" data-people-locked="">
        <Lock className="mx-auto mb-2 size-5" aria-hidden />
        {t('people.locked')}
      </div>
    );
  return (<ContentAreaDrag>
    <div className="space-y-4" data-people="">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('people.search')} aria-label={t('people.search')} className="pl-8" />
        </label>
        <Button variant="primary" onClick={() => setCreating(true)} data-people-new="">
          <Plus className="size-4" aria-hidden /> {t('people.new')}
        </Button>
        {/* ADR 0348: aus dem Dienstleisterverzeichnis der Arbeitsgruppe */}
        {snapshot.project.role !== 'guest' && directory.length > 0 && (
          <Button variant="ghost" onClick={() => setPicking(true)} data-people-from-providers="">
            <Building2 className="size-4" aria-hidden /> {t('prov.fromDirectory')}
          </Button>
        )}
        {picking && <ProviderPicker pid={pid} areaId={newAreaId(areaFilter ?? 'alle')} onClose={() => setPicking(false)} />}
        <CardSwitch mode={view} onChange={setView} />
        <Button variant="ghost" onClick={() => openViewExport()} data-people-export="">
          <Download className="size-4" aria-hidden /> {t('export.view')}
        </Button>
        <Button variant="ghost" disabled={!items.length} onClick={() => void downloadVcards(items, `${snapshot.project.name} ${t('tools.people')}`)} data-people-vcard="">
          <ContactIcon className="size-4" aria-hidden /> {t('people.vcard')}
        </Button>
        {rights.lead && (
          <Button variant="ghost" onClick={() => setManaging(true)} data-people-access="">
            <Lock className="size-4" aria-hidden /> {t('people.access')}
          </Button>
        )}
      </div>
      <p className="text-xs text-zinc-500">{t('people.intro')}</p>
      {/* klein starten: der Filter erscheint erst, wenn es verschiedene Rollen gibt */}
      {(['providers', 'guests', 'other'] as const).filter((k) => counts[k] > 0).length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('people.kind.label')} data-people-kinds="">
          {(['all', 'providers', 'guests', 'other'] as const).filter((k) => k === 'all' || counts[k] > 0).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              disabled={k !== 'all' && !counts[k]}
              onClick={() => setKind(k)}
              className="min-h-9 rounded-full border border-zinc-200 px-3 text-sm aria-pressed:border-zinc-900 aria-pressed:bg-zinc-900 aria-pressed:text-white disabled:opacity-40 dark:border-zinc-700 dark:aria-pressed:border-zinc-100 dark:aria-pressed:bg-zinc-100 dark:aria-pressed:text-zinc-900"
              data-people-kind={k}
            >
              {t(`people.kind.${k}` as MessageKey)} <span className="tabular-nums opacity-70">{counts[k]}</span>
            </button>
          ))}
        </div>
      )}
      {!list.data ? (
        <ViewSkeleton kind="table" />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400" data-people-empty="">
          <p>{t(q ? 'people.noMatch' : areaFilter && areaFilter !== 'alle' ? 'businessArea.emptyPeople' : 'people.empty')}</p>
          {!q && (
            <Button variant="secondary" className="mt-3" onClick={() => setCreating(true)} data-empty-action="">
              <Plus className="size-4" aria-hidden /> {t('people.new')}
            </Button>
          )}
        </div>
      ) : (
        view === 'karten' ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-people-cards="">
            {items.map((c) => (
              <ContactCard key={c.id} contact={c} roles={rolesOf(involved, c.id)} onOpen={() => open(c.id)} />
            ))}
          </ul>
        ) : (
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800" data-people-rows="">
            {items.map((c) => (
              <ContactRow key={c.id} pid={pid} contact={c} roles={rolesOf(involved, c.id)} snapshot={snapshot} onOpen={() => open(c.id)} onOpenTask={onOpenTask} onOpenEvent={openEvent} />
            ))}
          </ul>
        )
      )}
      {creating && (
        <Sheet open onClose={() => setCreating(false)} title={t('people.new')}>
          <ContactForm
            pid={pid}
            areas={areas}
            defaultAreaId={newAreaId(areaFilter ?? 'alle')}
            onDone={(id) => {
              setCreating(false);
              if (!id) return;
              // U04: aus einem anderen Werkzeug angelegt („Kontakt anlegen“ am Termin) → gleich dorthin zurück
              const back = create ? takeReturn(pid) : null;
              if (back) {
                toast(t('people.createdBack'), { kind: 'success' });
                void navigate({ href: back.href });
              } else open(id);
            }}
          />
        </Sheet>
      )}
      {managing && <AccessSheet snapshot={snapshot} onClose={() => setManaging(false)} />}
      {contactId && <ContactSheet pid={pid} snapshot={snapshot} areas={areas} contactId={contactId} onClose={() => open()} onOpen={(id) => open(id)} onOpenTask={onOpenTask} />}
    </div>
</ContentAreaDrag>
  );
}

type Form = { name: string; email: string; phone: string; organization: string; functionLabel: string; note: string; areaId: string; mobile: string; website: string; address: string; extraLabel: string; extraValue: string };

/** ADR 0250: Profilbild im Browser quadratisch zuschneiden und verkleinern (≤ 320 px, WebP) – nie das Original hochladen */
async function squarePhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const side = Math.min(image.width, image.height);
    const draw = (edge: number, q: number) => {
      const out = Math.min(edge, side);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = out;
      canvas.getContext('2d')!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, out, out);
      return canvas.toDataURL('image/webp', q);
    };
    let data = draw(320, 0.82);
    for (const [edge, q] of [[256, 0.75], [200, 0.7], [160, 0.6]] as const) if (data.length > 80_000) data = draw(edge, q);
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ContactForm({ pid, areas, contact, defaultAreaId, onDone }: { pid: string; areas: AreaDto[]; contact?: ContactDto; defaultAreaId?: string | null; onDone: (id?: string) => void }) {
  const [f, setF] = useState<Form>({ name: contact?.name ?? '', email: contact?.email ?? '', phone: contact?.phone ?? '', organization: contact?.organization ?? '', functionLabel: contact?.functionLabel ?? '', note: contact?.note ?? '', areaId: contact?.areaId ?? defaultAreaId ?? '', mobile: contact?.mobile ?? '', website: contact?.website ?? '', address: contact?.address ?? '', extraLabel: contact?.extraLabel ?? '', extraValue: contact?.extraValue ?? '' });
  // undefined = unverändert, null = entfernen, Text = neues Bild
  const [photo, setPhoto] = useState<string | null | undefined>(undefined);
  const [photoError, setPhotoError] = useState(false);
  const preview = photo === undefined ? (contact?.photoUrl ?? null) : photo;
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Form, v: string) => setF((x) => ({ ...x, [k]: v }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const website = f.website.trim() && !/^https?:\/\//i.test(f.website.trim()) ? `https://${f.website.trim()}` : f.website.trim();
    const body = { name: f.name.trim(), email: f.email.trim() || null, phone: f.phone.trim() || null, organization: f.organization.trim() || null, functionLabel: f.functionLabel.trim() || null, note: f.note.trim() || null, mobile: f.mobile.trim() || null, website: website || null, address: f.address.trim() || null, extraLabel: f.extraValue.trim() ? f.extraLabel.trim() || null : null, extraValue: f.extraValue.trim() || null, ...(photo !== undefined ? { photo } : {}) };
    try {
      if (contact) {
        await track(`contact:${contact.id}`, 'contact.patch', t('people.master'), api.patch(`/api/projects/${pid}/people/${contact.id}`, { opId: newOpId(), expectedVersion: contact.version, patch: body }), { projectId: pid });
        void queryClient.invalidateQueries({ queryKey: key(pid) });
        onDone(contact.id);
      } else {
        const id = newUuid();
        const r = await api.post<ContactCreatedDto>(`/api/projects/${pid}/people`, { opId: newOpId(), id, ...body, areaId: f.areaId || null });
        void queryClient.invalidateQueries({ queryKey: key(pid) });
        if (r.similar.length) toast(t('people.similar', { names: r.similar.map((x) => x.name).join(', ') }));
        onDone(id);
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" data-contact-form="">
      <div className="flex items-start gap-4">
        <div className="shrink-0 space-y-1 text-center" data-contact-photo="">
          <Avatar name={f.name || '?'} src={preview} size="xl" />
          {preview && (
            <button type="button" className="min-h-9 text-xs text-zinc-500 hover:underline" onClick={() => setPhoto(null)}>
              {t('profile.removeImage')}
            </button>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <Field label={t('people.name')}>
            <Input required autoFocus value={f.name} maxLength={200} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <FileDrop
            compact
            label={t('people.photo')}
            hint={t('people.photoHint')}
            accept="image/png,image/jpeg,image/webp"
            onFiles={(files) => {
              const file = files[0];
              if (!file) return;
              setPhotoError(false);
              if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10_000_000) return setPhotoError(true);
              squarePhoto(file).then(setPhoto, () => setPhotoError(true));
            }}
          />
          {photoError && <Notice kind="error">{t('profile.imageError')}</Notice>}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('people.email')}>
          <Input type="email" value={f.email} maxLength={254} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <Field label={t('people.phone')}>
          <Input type="tel" value={f.phone} maxLength={60} onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <Field label={t('people.f.mobile')}>
          <Input type="tel" value={f.mobile} maxLength={60} onChange={(e) => set('mobile', e.target.value)} data-field="mobile" />
        </Field>
        <Field label={t('people.f.website')}>
          <Input type="url" inputMode="url" value={f.website} maxLength={300} placeholder="https://" onChange={(e) => set('website', e.target.value)} data-field="website" />
        </Field>
        <Field label={t('people.organization')}>
          <Input value={f.organization} maxLength={200} onChange={(e) => set('organization', e.target.value)} />
        </Field>
        <Field label={t('people.function')} hint={t('people.functionHint')}>
          <Input value={f.functionLabel} maxLength={80} onChange={(e) => set('functionLabel', e.target.value)} />
        </Field>
      </div>
      <Field label={t('people.f.address')}>
        <textarea value={f.address} rows={2} maxLength={300} onChange={(e) => set('address', e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" data-field="address" />
      </Field>
      <div className="grid grid-cols-[minmax(0,10rem)_1fr] gap-3">
        <Field label={t('people.extraLabel')}>
          <Input value={f.extraLabel} maxLength={40} placeholder={t('people.extraLabelPh')} onChange={(e) => set('extraLabel', e.target.value)} data-field="extraLabel" />
        </Field>
        <Field label={t('people.extraValue')}>
          <Input value={f.extraValue} maxLength={200} onChange={(e) => set('extraValue', e.target.value)} data-field="extraValue" />
        </Field>
      </div>
      <Field label={t('people.note')} hint={t('people.noteHint')}>
        <textarea value={f.note} rows={2} maxLength={2000} onChange={(e) => set('note', e.target.value)} className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" />
      </Field>
      {!contact && areas.length > 0 && (
        <Field label={t('people.area')}>
          <Select value={f.areaId} onChange={(e) => set('areaId', e.target.value)}>
            <option value="">{t('areas.general')}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!f.name.trim()}>
          {contact ? t('common.save') : t('people.create')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => onDone(contact?.id)}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function ContactSheet({ pid, snapshot, areas, contactId, onClose, onOpen, onOpenTask }: { pid: string; snapshot: ProjectSnapshotDto; areas: AreaDto[]; contactId: string; onClose: () => void; onOpen: (id: string) => void; onOpenTask?: (id: string) => void }) {
  const full = useDetailFull('contact');
  const q = useQuery({ queryKey: key(pid, 'one', contactId), queryFn: () => api.get<{ contact: ContactDto; items: (RegistrationDto & { eventTitle: string; eventDay: string | null })[]; uses?: ContactUsesDto }>(`/api/projects/${pid}/people/${contactId}`), retry: false });
  const [edit, setEdit] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  const c = useBusinessAreaItems(pid, 'contact', q.data ? [q.data.contact] : [])[0];
  async function remove() {
    try {
      await api.del(`/api/projects/${pid}/people/${contactId}`, { opId: newOpId() });
      void queryClient.invalidateQueries({ queryKey: key(pid) });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'events'] });
      toast(t('people.removed'), { kind: 'success' });
      onClose();
    } catch (e) {
      fail(e);
    }
  }
  return (
    <Sheet
      open
      onClose={onClose}
      dock
      detail="contact"
      fullLayout={edit ? undefined : 'own'}
      step={{ id: contactId, onOpen }}
      title={c?.name ?? t('people.contact')}
      tinted={!edit}
      header={
        <DetailHead
          title={c?.name ?? t('people.contact')}
          meta={c && <>{c.functionLabel && <span className="text-xs text-zinc-500">{c.functionLabel}</span>}<AreaPath areaId={c.areaId} /></>}
          contentKey={`contact:${contactId}`}
          actions={c && !edit ? <><ContentInlineMenu content={{kind:'contact',projectId:pid,item:c}} /><Button variant="ghost" onClick={() => setEdit(true)}>{t('people.edit')}</Button></> : undefined}
        />
      }
    >
      {q.isError ? (
        <Notice kind="error">{t('people.gone')}</Notice>
      ) : !c ? (
        <ViewSkeleton kind="table" />
      ) : edit ? (
        <ContactForm pid={pid} areas={areas} contact={c} onDone={() => setEdit(false)} />
      ) : (
        (() => {
          const personEl = (
            <>
          {/* ADR 0176 (S4): Identität · erlaubte Kontaktdaten · Mitwirkung · Anmeldungen. Personenbezug ≠ Konto/Zugriff */}
          <DetailSection id={`contact-${c.id}-identity`} title={t('people.sec.identity')} icon={UserRound} data-contact-master="" data-detail-section="identitaet">
            {c.photoUrl && <img src={c.photoUrl} alt="" className="size-24 rounded-2xl object-cover shadow-sm" data-contact-photo-detail="" />}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {(['organization', 'functionLabel'] as const).map((k) =>
                c[k] ? (
                  <div key={k} className="contents">
                    <dt className="text-zinc-500">{t(`people.f.${k}` as MessageKey)}</dt>
                    <dd className="min-w-0 break-words">{c[k]}</dd>
                  </div>
                ) : null,
              )}
            </dl>
            {c.note && <p className="whitespace-pre-wrap break-words text-sm text-zinc-700 dark:text-zinc-300">{c.note}</p>}
            {c.sourceIntakeId && <p className="text-xs text-zinc-500">{t('people.fromIntake')}</p>}
            {!c.organization && !c.functionLabel && !c.note && <p className="text-sm text-zinc-500">{t('people.noIdentity')}</p>}
          </DetailSection>
          {waysOf(c).length > 0 && (
            <DetailSection id={`contact-${c.id}-reach`} title={t('people.sec.reach')} icon={Mail} data-detail-section="kontakt">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {waysOf(c).map((w) => (
                  <div key={w.kind} className="contents">
                    <dt className="text-zinc-500">{w.label}</dt>
                    <dd className="min-w-0 break-words">{w.href ? <a href={w.href} target={w.kind === 'website' ? '_blank' : undefined} rel="noreferrer" className="hover:underline">{w.value}</a> : <span className="whitespace-pre-wrap">{w.value}</span>}</dd>
                  </div>
                ))}
              </dl>
              <ContactWays contact={c} className="pt-2" />
            </DetailSection>
          )}
          <ProviderSection pid={pid} ws={snapshot.project.workspaceId} contact={c} canLink={snapshot.project.role !== 'guest'} />
          {snapshot.project.role === 'lead' && <ContactAccess pid={pid} contact={c} />}
            </>
          );
          const usesEl = (
            <>
          {q.data?.uses && (q.data.uses.runSheets.length > 0 || q.data.uses.materials.length > 0) && (
            <DetailSection id={`contact-${c.id}-uses`} title={t('people.uses')} icon={ListOrdered} data-contact-uses="" data-detail-section="vorkommen">
              <ul className="text-sm">
                {q.data.uses.runSheets.map((u) => (
                  <li key={u.id}>
                    <button type="button" className="flex min-h-10 items-center gap-2 text-left hover:underline" onClick={() => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { ablauf: u.id } })} data-use-runsheet={u.title}>
                      <ListOrdered className="size-4 shrink-0 text-zinc-500" aria-hidden />
                      {t(u.rows === 1 ? 'people.useRunSheet1' : 'people.useRunSheet', { title: u.title, n: u.rows })}
                    </button>
                  </li>
                ))}
                {q.data.uses.materials.map((u) => (
                  <li key={u.id}>
                    <button type="button" className="flex min-h-10 items-center gap-2 text-left hover:underline" onClick={() => void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: pid }, search: { material: u.id } })} data-use-material={u.title}>
                      <ClipboardList className="size-4 shrink-0 text-zinc-500" aria-hidden />
                      {t(u.rows === 1 ? 'people.useMaterial1' : 'people.useMaterial', { title: u.title, n: u.rows })}
                    </button>
                  </li>
                ))}
              </ul>
            </DetailSection>
          )}
            </>
          );
          const registrationsEl = (
            <>
          <DetailSection id={`contact-${c.id}-registrations`} title={t('people.registrations')} icon={CalendarClock} count={q.data!.items.length} data-contact-registrations="" data-detail-section="anmeldungen">
            {snapshot.project.tools.includes('events') && snapshot.project.role !== 'guest' && <ContactInvite pid={pid} contactId={c.id} registered={new Set(q.data!.items.filter((r) => r.state !== 'cancelled').map((r) => r.eventId))} />}
            {q.data!.items.length === 0 ? (
              <p className="text-sm text-zinc-500">{t('people.noRegistrations')}</p>
            ) : (
              <ul className="text-sm">
                {q.data!.items.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="min-h-10 text-left hover:underline" onClick={() => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { termin: r.eventId } })}>
                      {r.eventTitle} · {t(`reg.state.${r.state}` as MessageKey)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </DetailSection>
            </>
          );
          const involvementEl = (
            <>
          {/* ADR 0117: Aufgaben, bei denen diese Person Ansprechperson ist */}
          <DetailSection id={`contact-${c.id}-involvement`} title={t('people.involvement')} icon={Link2} data-contact-involvement="" data-detail-section="mitwirkung">
            <Linked projectId={pid} self={{ kind: 'contact', id: c.id }} tools={snapshot.project.tools} projectKey={snapshot.project.key} onOpenTask={onOpenTask} />
          </DetailSection>
            </>
          );
          const dangerEl = (
          <div className="space-y-2 border-t border-zinc-200 pt-6 dark:border-zinc-800" data-contact-danger="">
            {!confirm ? (
              <Button variant="ghost" onClick={() => setConfirm(true)}>
                {t('people.remove')}
              </Button>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" onClick={() => void remove()} data-contact-remove="">
                  {t('people.removeConfirm')}
                </Button>
                <Button variant="ghost" onClick={() => setConfirm(false)}>
                  {t('common.cancel')}
                </Button>
              </div>
            )}
            {confirm && <p className="text-xs text-zinc-500">{t('people.removeHint')}</p>}
          </div>
          );
          // ADR 0360: im Vollbild nebeneinander – links die Person (Wege, Dienstleister, Zugang), in der Mitte wo sie
          // vorkommt (Abläufe, Material, Anmeldungen), rechts ihre Mitwirkung an Aufgaben; jede Spalte scrollt für sich
          if (full)
            return (
              <div className="grid h-full min-h-0 grid-cols-3 gap-4 p-4 lg:gap-6 lg:p-6" data-contact-detail={c.id} data-contact-full="">
                <div className="min-h-0 space-y-4 overflow-y-auto" data-contact-full-person="">{personEl}{dangerEl}</div>
                <div className="min-h-0 space-y-4 overflow-y-auto" data-contact-full-uses="">{usesEl}{registrationsEl}</div>
                <div className="min-h-0 space-y-4 overflow-y-auto" data-contact-full-involvement="">{involvementEl}</div>
              </div>
            );
          return (
            <div className="space-y-4" data-contact-detail={c.id}>
              {personEl}
              {usesEl}
              {involvementEl}
              {registrationsEl}
              {dangerEl}
            </div>
          );
        })()
      )}
    </Sheet>
  );
}

type PeopleKind = 'all' | 'providers' | 'guests' | 'other';
const kindOf = (c: ContactDto): Exclude<PeopleKind, 'all'> => (c.provider ? 'providers' : c.registrations > 0 ? 'guests' : 'other');

/** ADR 0351: Verbindung zum Dienstleisterverzeichnis – zeigen, herstellen, lösen */
function ProviderSection({ pid, ws, contact: c, canLink }: { pid: string; ws: string; contact: ContactDto; canLink: boolean }) {
  const providers = useProviderNames(pid, canLink && !c.provider);
  const [pick, setPick] = useState('');
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(false);
  const navigate = useNavigate();
  const save = async (providerId: string | null) => {
    try {
      const u = await api.patch<ContactDto>(`/api/projects/${pid}/people/${c.id}`, { opId: newOpId(), expectedVersion: c.version, patch: { providerId } });
      queryClient.setQueryData<{ contact: ContactDto }>(key(pid, 'one', c.id), (x) => (x ? { ...x, contact: u } : x));
      void queryClient.invalidateQueries({ queryKey: key(pid, 'list') });
      toast(t(providerId ? 'people.providerLinked' : 'people.providerUnlinked'));
    } catch (e) {
      fail(e);
    }
  };
  if (!c.provider && (!canLink || !providers.length)) return null;
  const guess = c.provider ? null : providers.find((p) => [c.organization, c.name].some((x) => x && x.trim().toLowerCase() === p.name.trim().toLowerCase()));
  // klein starten: ohne Verbindung und ohne passende Firma nur ein leiser Knopf statt eines ganzen Abschnitts
  if (!c.provider && !guess && !open)
    return (
      <Button variant="ghost" className="text-zinc-500" onClick={() => setOpen(true)} data-provider-connect-open="">
        <Building2 className="size-4" aria-hidden /> {t('people.providerConnect')}
      </Button>
    );
  return (
    <DetailSection id={`contact-${c.id}-provider`} title={t('people.provider')} icon={Building2} data-contact-provider="" data-detail-section="dienstleister">
      {c.provider ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 flex-1">
            <span className="font-medium">{c.provider.name}</span>
            {c.provider.trade && <span className="text-zinc-500"> · {c.provider.trade}</span>}
          </span>
          <Button variant="ghost" onClick={() => void navigate({ to: '/dienstleister', search: { w: ws } })} data-provider-open="">
            {t('people.providerOpen')}
          </Button>
          {canLink && (
            <Button variant="ghost" onClick={() => setRating((x) => !x)} aria-expanded={rating} data-provider-rate="">
              <Star className="size-4" aria-hidden /> {t('people.providerRate')}
            </Button>
          )}
          {canLink && (
            <Button variant="ghost" onClick={() => void save(null)} data-provider-unlink="">
              <Unlink className="size-4" aria-hidden /> {t('people.providerUnlink')}
            </Button>
          )}
          {rating && (
            <div className="w-full">
              <ExperienceForm ws={ws} providerId={c.provider.id} projectId={c.projectId} onDone={() => setRating(false)} />
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2 text-sm">
          <p className="w-full text-zinc-600 dark:text-zinc-400">{t('people.providerHint')}</p>
          <Select value={pick || guess?.id || ''} onChange={(e) => setPick(e.target.value)} aria-label={t('people.provider')} className="w-64" data-provider-select="">
            <option value="">{t('people.providerPick')}</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.trade ? ` · ${p.trade}` : ''}
              </option>
            ))}
          </Select>
          <Button variant="secondary" disabled={!(pick || guess)} onClick={() => void save(pick || guess!.id)} data-provider-link="">
            <Link2 className="size-4" aria-hidden /> {t('people.providerLink')}
          </Button>
        </div>
      )}
    </DetailSection>
  );
}

/** Freischaltung: wer außer der Leitung Personendaten sieht (nur Mitglieder) */
function AccessSheet({ snapshot, onClose }: { snapshot: ProjectSnapshotDto; onClose: () => void }) {
  const pid = snapshot.project.id;
  const a = usePeopleAccess(pid);
  const [ids, setIds] = useState<string[] | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const cur = ids ?? a.data?.userIds ?? [];
  const curDays = days ?? (a.data?.retentionDays?.toString() ?? '');
  const members = snapshot.members.filter((m) => m.role === 'member' && !m.viaLink);
  async function save() {
    try {
      await api.put(`/api/projects/${pid}/people/access`, { opId: newOpId(), userIds: cur, retentionDays: curDays ? Number(curDays) : null });
      void queryClient.invalidateQueries({ queryKey: key(pid, 'access') });
      toast(t('people.accessSaved'), { kind: 'success' });
      onClose();
    } catch (e) {
      fail(e);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('people.access')}>
      <div className="space-y-3" data-people-access-sheet="">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('people.accessIntro')}</p>
        {members.length === 0 ? (
          <p className="text-sm text-zinc-500">{t('people.accessNone')}</p>
        ) : (
          members.map((m) => (
            <label key={m.userId} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={cur.includes(m.userId)} onChange={(e) => setIds(e.target.checked ? [...cur, m.userId] : cur.filter((x) => x !== m.userId))} />
              {m.name}
            </label>
          ))
        )}
        <Field label={t('people.retention')} hint={t('people.retentionHint')}>
          <Input type="number" min={30} max={3650} inputMode="numeric" value={curDays} placeholder={t('people.retentionNever')} onChange={(e) => setDays(e.target.value)} className="w-32" />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => void save()}>
            {t('common.save')}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** ADR 0361: Kontakt direkt als Gast zu einem Termin hinzufügen (statt den Umweg über den Termin) */
function ContactInvite({ pid, contactId, registered }: { pid: string; contactId: string; registered: Set<string> }) {
  const [open, setOpen] = useState(false);
  const [eventId, setEventId] = useState('');
  const [busy, setBusy] = useState(false);
  const ev = useQuery({ queryKey: ['p', pid, 'events', 'list'], queryFn: () => api.get<{ items: ProjectEventDto[] }>(`/api/projects/${pid}/events`), enabled: open, retry: false, staleTime: 60_000 });
  const today = new Date().toISOString().slice(0, 10);
  const events = (ev.data?.items ?? []).filter((e) => (e.state === 'scheduled' || e.state === 'draft') && !registered.has(e.id) && (!e.startDay || e.startDay >= today)).sort((a, b) => (a.startDay ?? '').localeCompare(b.startDay ?? ''));
  async function add() {
    if (!eventId) return;
    setBusy(true);
    try {
      await api.post(`/api/events/${eventId}/registrations`, { opId: newOpId(), id: newUuid(), contactId, state: 'confirmed' });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'people'] });
      void queryClient.invalidateQueries({ queryKey: ['p', pid, 'events'] });
      toast(t('people.invited'), { kind: 'success' });
      setOpen(false);
      setEventId('');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <Button variant="ghost" onClick={() => setOpen(true)} data-contact-invite="">
        <CalendarPlus className="size-4" aria-hidden /> {t('people.invite')}
      </Button>
    );
  return (
    <div className="flex flex-wrap items-end gap-2" data-contact-invite-form="">
      {ev.data && !events.length ? (
        <p className="text-sm text-zinc-500">{t('people.inviteNone')}</p>
      ) : (
        <Select value={eventId} onChange={(e) => setEventId(e.target.value)} aria-label={t('reg.event')} className="w-64" data-contact-invite-event="">
          <option value="">{t('reg.pickEvent')}</option>
          {events.map((e) => (
            <option key={e.id} value={e.id}>
              {[e.title, e.startDay ? formatDate(e.startDay) : ''].filter(Boolean).join(' · ')}
            </option>
          ))}
        </Select>
      )}
      <Button variant="primary" busy={busy} disabled={!eventId} onClick={() => void add()} data-contact-invite-add="">
        {t('people.inviteAdd')}
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        {t('common.cancel')}
      </Button>
    </div>
  );
}
