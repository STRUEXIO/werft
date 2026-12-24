import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Contact, Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { ROLE_SUGGESTIONS, type ContactDto, type LinkRoleDto, type LinkedItemDto, type RoleTargetKind } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient, useLinks } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input } from '../../ui/ui.js';
import { setContentLink } from '../project/Linked.js';
import { track } from '../../platform/saveStatus.js';

/** Nachprüfung 0.167.1: Kontextrollen sind Eigenschaften des Anlasses – Speicherstatus im Kopf des Anlasses */
const roleTrack = <T,>(projectId: string, target: { kind: string; id: string }, p: Promise<T>) =>
  // ADR 0227: Zeilenhinweis/Filter „Beteiligte“ gleich nachziehen
  track(`${target.kind}:${target.id}`, 'roles', t('roles.op'), p, { projectId }).finally(() => void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'taskContacts'] }));

/**
 * ADR 0135 (Briefing Paket D): Beteiligte an einem Anlass – Person, „Rolle hier“ und konkreter Beitrag. Ohne Rolle bleibt
 * die bekannte Ansprechperson. Rein beschreibend: keine Einladung, kein Konto, kein Zugriff. Nur mit Personendaten-Recht
 * (sonst liefert der Server keine Kontakte und keine Rollen).
 */
type Target = { kind: RoleTargetKind; id: string };
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const reload = (pid: string) => void queryClient.invalidateQueries({ queryKey: ['p', pid, 'links'] });
const ROLE_LIST = 'werft-role-suggestions';

function RoleSuggestions() {
  return (
    <datalist id={ROLE_LIST}>
      {ROLE_SUGGESTIONS.map((r) => (
        <option key={r} value={r} />
      ))}
    </datalist>
  );
}

export function RoleChips({ roles }: { roles: LinkRoleDto[] }) {
  return (
    <span className="mt-1 block space-y-1" data-roles="">
      {roles.map((r) => (
        <span key={r.id} className="block text-sm">
          <span className="mr-2 inline-block rounded-full border border-zinc-300 px-2 text-xs font-medium dark:border-zinc-600" data-role={r.role}>
            {r.role}
          </span>
          {r.contribution && <span className="text-zinc-600 dark:text-zinc-400">{r.contribution}</span>}
        </span>
      ))}
    </span>
  );
}

/** Beteiligte an einer Aufgabe (bzw. einem anderen Anlass) – unter der internen Zuständigkeit, kompakt */
export function Participants({ projectId, target, canEdit, adding, onAddingDone }: { projectId: string; target: Target; canEdit: boolean; adding?: boolean; onAddingDone?: () => void }) {
  const q = useLinks(projectId, target.kind, target.id, !target.id.startsWith('tmp-'));
  const navigate = useNavigate();
  const [editing, setEditing] = useState<LinkedItemDto | null>(null);
  const [assigning, setAssigning] = useState<LinkRoleDto | null>(null);
  const people = (q.data?.items ?? []).filter((x) => x.kind === 'contact');
  const open = q.data?.openRoles ?? [];
  if (!people.length && !open.length && !adding) return null;
  return (
    <section aria-label={t('roles.title')} className="space-y-2" data-participants="">
      {(people.length > 0 || open.length > 0) && <h3 className="text-sm font-medium">{t('roles.title')}</h3>}
      <ul className="space-y-1">
        {people.map((x) => (
          <li key={x.id} className="flex items-start gap-2" data-participant={x.title}>
            <button type="button" onClick={() => void navigate({ to: '/p/$projectId/personen', params: { projectId }, search: { kontakt: x.id } })} className="flex min-h-10 min-w-0 flex-1 items-start gap-2 text-left text-sm">
              <Contact className="mt-1 size-4 shrink-0 text-zinc-500" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block font-medium hover:underline">{x.title}</span>
                {x.roles?.length ? <RoleChips roles={x.roles} /> : <span className="block text-xs text-zinc-500">{t('link.rel.contact')}</span>}
              </span>
            </button>
            {canEdit && (
              <button type="button" onClick={() => setEditing(x)} aria-label={t('roles.editOf', { name: x.title })} className="grid size-10 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" data-participant-edit={x.title}>
                <Pencil className="size-4" aria-hidden />
              </button>
            )}
          </li>
        ))}
        {open.map((r) => (
          <li key={r.id} className="flex items-start gap-2" data-open-role={r.role}>
            <span className="flex min-h-10 min-w-0 flex-1 items-start gap-2 text-sm">
              <UserPlus className="mt-1 size-4 shrink-0 text-zinc-400" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-zinc-600 dark:text-zinc-400">{t('roles.open')}</span>
                <RoleChips roles={[r]} />
              </span>
            </span>
            {canEdit && (
              <Button variant="ghost" onClick={() => setAssigning(r)} data-open-role-assign={r.role}>
                {t('roles.assign')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {editing && <RoleSheet projectId={projectId} contact={{ id: editing.id, name: editing.title }} target={target} roles={editing.roles ?? []} onClose={() => setEditing(null)} />}
      {adding && <AddPersonSheet projectId={projectId} target={target} exclude={people.map((x) => x.id)} onClose={() => onAddingDone?.()} />}
      {assigning && <AssignSheet projectId={projectId} role={assigning} onClose={() => setAssigning(null)} />}
    </section>
  );
}

function useContacts(projectId: string, q: string) {
  return useQuery({ queryKey: ['p', projectId, 'people', 'list', q], queryFn: () => api.get<{ items: ContactDto[] }>(`/api/projects/${projectId}/people${q ? `?q=${encodeURIComponent(q)}` : ''}`) });
}

/** „Person hinzufügen“: Kontakt suchen, optional Rolle hier und Beitrag */
function AddPersonSheet({ projectId, target, exclude, onClose }: { projectId: string; target: Target; exclude: string[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<ContactDto | null>(null);
  const [role, setRole] = useState('');
  const [contribution, setContribution] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useContacts(projectId, q.trim());
  const cands = (list.data?.items ?? []).filter((c) => !exclude.includes(c.id));
  async function save() {
    if (!pick) return;
    setBusy(true);
    try {
      if (role.trim()) await roleTrack(projectId, target, api.post(`/api/projects/${projectId}/link-roles`, { opId: newOpId(), id: newUuid(), contactId: pick.id, target, role: role.trim(), contribution: contribution.trim() || null }));
      else await setContentLink(projectId, { kind: 'contact', id: pick.id }, target, true);
      reload(projectId);
      toast(t('roles.added', { name: pick.name }));
      onClose();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('roles.addPerson')}>
      <div className="space-y-4" data-add-person="">
        {!pick ? (
          <>
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('roles.searchPerson')} aria-label={t('roles.searchPerson')} />
            <ul>
              {cands.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => setPick(c)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" data-pick-person={c.name}>
                    <Contact className="size-4 shrink-0 text-zinc-500" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    {c.organization && <span className="shrink-0 text-xs text-zinc-500">{c.organization}</span>}
                  </button>
                </li>
              ))}
              {list.data && !cands.length && <li className="text-sm text-zinc-500">{t('palette.empty')}</li>}
            </ul>
          </>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <p className="text-sm">
              <span className="font-medium">{pick.name}</span>{' '}
              <button type="button" className="text-zinc-500 underline" onClick={() => setPick(null)}>
                {t('roles.otherPerson')}
              </button>
            </p>
            <Field label={t('roles.roleHere')} hint={t('roles.roleHint')}>
              <Input value={role} onChange={(e) => setRole(e.target.value)} list={ROLE_LIST} maxLength={40} data-role-input="" />
            </Field>
            <Field label={t('roles.contribution')}>
              <Input value={contribution} onChange={(e) => setContribution(e.target.value)} maxLength={500} data-contribution-input="" />
            </Field>
            <RoleSuggestions />
            <p className="text-xs text-zinc-500">{t('roles.noAccess')}</p>
            <Button type="submit" variant="primary" busy={busy} data-add-person-save="">
              {t('roles.add')}
            </Button>
          </form>
        )}
      </div>
    </Sheet>
  );
}

/** Rollen einer Person an diesem Anlass bearbeiten (mehrere je Paar), hinzufügen, löschen */
export function RoleSheet({ projectId, contact, target, roles: initial, onClose }: { projectId: string; contact: { id: string; name: string }; target: Target & { title?: string }; roles: LinkRoleDto[]; onClose: () => void }) {
  // immer den aktuellen Stand des Paars zeigen (nach Speichern, Löschen oder fremder Änderung)
  const live = useLinks(projectId, 'contact', contact.id);
  const roles = live.data ? (live.data.items.find((x) => x.id === target.id)?.roles ?? []) : initial;
  const [role, setRole] = useState('');
  const [contribution, setContribution] = useState('');
  async function add() {
    if (!role.trim()) return;
    try {
      await roleTrack(projectId, target, api.post(`/api/projects/${projectId}/link-roles`, { opId: newOpId(), id: newUuid(), contactId: contact.id, target: { kind: target.kind, id: target.id }, role: role.trim(), contribution: contribution.trim() || null }));
      setRole('');
      setContribution('');
      reload(projectId);
    } catch (e) {
      fail(e);
    }
  }
  return (
    <Sheet open onClose={onClose} title={target.title ? (contact.name ? t('roles.sheetTitleAt', { name: contact.name, at: target.title }) : t('roles.atTitle', { at: target.title })) : t('roles.sheetTitle', { name: contact.name })}>
      <div className="space-y-6" data-role-sheet="">
        <ul className="space-y-4">
          {roles.map((r) => (
            <RoleRow key={`${r.id}-${r.version}`} projectId={projectId} role={r} />
          ))}
          {!roles.length && <li className="text-sm text-zinc-500">{t('roles.none')}</li>}
        </ul>
        <form
          className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <h3 className="text-sm font-medium">{t('roles.addRole')}</h3>
          <Field label={t('roles.roleHere')}>
            <Input value={role} onChange={(e) => setRole(e.target.value)} list={ROLE_LIST} maxLength={40} data-new-role="" />
          </Field>
          <Field label={t('roles.contribution')}>
            <Input value={contribution} onChange={(e) => setContribution(e.target.value)} maxLength={500} data-new-contribution="" />
          </Field>
          <RoleSuggestions />
          <Button type="submit" disabled={!role.trim()} data-role-add="">
            <Plus className="size-4" aria-hidden /> {t('roles.addRole')}
          </Button>
        </form>
        <div className="border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <Button
            variant="ghost"
            onClick={() => {
              void setContentLink(projectId, { kind: 'contact', id: contact.id }, target, false).then(() => reload(projectId));
              onClose();
            }}
            data-participant-remove=""
          >
            <Trash2 className="size-4" aria-hidden /> {t('roles.removePerson')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

function RoleRow({ projectId, role: r }: { projectId: string; role: LinkRoleDto }) {
  const [role, setRole] = useState(r.role);
  const [contribution, setContribution] = useState(r.contribution ?? '');
  const dirty = role.trim() !== r.role || (contribution.trim() || null) !== r.contribution;
  async function save() {
    try {
      await roleTrack(projectId, r.target, api.patch(`/api/projects/${projectId}/link-roles/${r.id}`, { opId: newOpId(), expectedVersion: r.version, patch: { role: role.trim(), contribution: contribution.trim() || null } }));
      reload(projectId);
    } catch (e) {
      // Versionskonflikt: aktuellen Stand zeigen statt still zu überschreiben
      if (e instanceof ApiError && e.status === 409) toast(t('roles.conflict'), { kind: 'error' });
      else fail(e);
      reload(projectId);
    }
  }
  async function remove() {
    try {
      await roleTrack(projectId, r.target, api.del(`/api/projects/${projectId}/link-roles/${r.id}`, { opId: newOpId() }));
      reload(projectId);
    } catch (e) {
      fail(e);
    }
  }
  return (
    <li className="space-y-2" data-role-row={r.role}>
      <div className="grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <Field label={t('roles.roleHere')}>
          <Input value={role} onChange={(e) => setRole(e.target.value)} list={ROLE_LIST} maxLength={40} />
        </Field>
        <Field label={t('roles.contribution')}>
          <Input value={contribution} onChange={(e) => setContribution(e.target.value)} maxLength={500} />
        </Field>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!dirty || !role.trim()} onClick={() => void save()} data-role-save="">
          {t('common.save')}
        </Button>
        <Button variant="ghost" onClick={() => void remove()} aria-label={t('roles.deleteOf', { role: r.role })}>
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>
    </li>
  );
}

/** Offene Rolle (aus einer Vorlage) einer Person zuordnen – echte Beteiligung, keine Einladung */
function AssignSheet({ projectId, role, onClose }: { projectId: string; role: LinkRoleDto; onClose: () => void }) {
  const [q, setQ] = useState('');
  const list = useContacts(projectId, q.trim());
  async function assign(c: ContactDto) {
    try {
      await roleTrack(projectId, role.target, api.patch(`/api/projects/${projectId}/link-roles/${role.id}`, { opId: newOpId(), expectedVersion: role.version, patch: { contactId: c.id } }));
      reload(projectId);
      onClose();
    } catch (e) {
      fail(e);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('roles.assignTitle', { role: role.role })}>
      <div className="space-y-3">
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('roles.searchPerson')} aria-label={t('roles.searchPerson')} />
        <ul>
          {(list.data?.items ?? []).map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => void assign(c)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" data-assign-person={c.name}>
                <Contact className="size-4 shrink-0 text-zinc-500" aria-hidden />
                {c.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}
