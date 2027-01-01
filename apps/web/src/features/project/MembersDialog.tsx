import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { PeopleRequest } from '../share/shareIntent.js';
import { ShareSummary } from '../share/ShareDialog.js';
import { useNavigate } from '@tanstack/react-router';
import { GUEST_ACCESS, MATERIAL_TOOLS, type GuestAccess, type ScopeTool } from '@werft/domain';
import type { AccessExplanationDto, AreaDto, GuestDto, InviteGuestResultDto, MemberRemovalDto, ProjectMemberDto, ProjectSnapshotDto } from '@werft/contracts';
import { useQuery } from '@tanstack/react-query';
import { setAreaMember } from '../areas/areaCommands.js';
import { formatDue, t, today as todayIso } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useGuests, useMe, useMembers } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Loading, LoadError, SkeletonBar } from '../../ui/Skeleton.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { areaTree } from '../areas/AreaBar.js';
import { openPreview, TaskPicker } from './Guests.js';
import { plannedPreviewId } from '../../platform/preview.js';
import { guestToolChoices, memberToolChoices, toolChoiceOf, toolsPreview, toolsText, ToolPicker, type ToolChoice } from '../share/GuestTools.js';
import { copyText } from '../../platform/clipboard.js';
import { Activity, Copy, Eye, Users } from 'lucide-react';
import { Avatar } from '../../ui/ViewSwitch.js';
import { TeamHints, TeamImport } from './TeamImport.js';
import { InvitationForm } from '../workspace/InvitationForm.js';
import { PendingMembers } from './PendingMembers.js';

/**
 * Project management brings in workspace members, changes roles, removes members; guests (P15): the project
 * management invites by email – to the entire project or individual areas, with stage.
 */
export function MembersDialog({ open, onClose, snapshot, request }: { open: boolean; onClose: () => void; snapshot: ProjectSnapshotDto; request?: PeopleRequest }) {
  const me = useMe();
  const navigate = useNavigate();
  const { project, members } = snapshot;
  const isLead = project.role === 'lead';
  const isGuest = project.role === 'guest';
  const wsMembers = useMembers(project.workspaceId, open && !isGuest);
  const candidates = (wsMembers.data?.items ?? []).filter((m) => !m.suspended && m.role !== 'guest' && !members.some((x) => x.userId === m.userId));
  const [pick, setPick] = useState('');
  // Audit 0.36 F02: Take over team (false = to, '' = without preselection, otherwise team ID)
  const [importing, setImporting] = useState<string | false>(false);
  // ADR 0063: Editing a Member's Access Profile
  const [profiling, setProfiling] = useState<string | null>(null);
  // ADR 0103: Statement “Why Access?” or Coordinate Area
  const [why, setWhy] = useState<string | null>(null);
  const [coordinating, setCoordinating] = useState<string | null>(null);
  const people = members.filter((m) => m.role !== 'guest');
  // ADR 0250: last active (calendar day) for the membership cards
  const activity = useQuery({ queryKey: ['p', project.id, 'members', 'activity'], queryFn: () => api.get<{ items: { userId: string; lastActiveDay: string }[] }>(`/api/projects/${project.id}/members/activity`), staleTime: 60_000, enabled: open && !isGuest });
  const lastDay = new Map((activity.data?.items ?? []).map((x) => [x.userId, x.lastActiveDay]));
  const guests = members.filter((m) => m.role === 'guest');
  const hiddenAreas = snapshot.areas.filter((a) => a.visibility === 'team').map((a) => a.name);

  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.project(project.id) });
  const fail = (e: unknown) => toast((e as Error).message, { kind: 'error' });

  async function add() {
    if (!pick) return;
    try {
      await api.post(`/api/projects/${project.id}/members`, { opId: newOpId(), userId: pick, role: 'member' });
      setPick('');
      await refresh();
    } catch (e) {
      fail(e);
    }
  }

  async function setToolPermission(m: ProjectMemberDto, manageTools: boolean) {
    try {
      await api.patch(`/api/projects/${project.id}/members/${m.userId}`, { opId: newOpId(), expectedVersion: m.version, patch: { manageTools } });
    } catch (e) {
      fail(e);
    } finally {
      await refresh();
    }
  }

  async function setRole(m: ProjectMemberDto, role: ProjectMemberDto['role']) {
    try {
      await api.patch(`/api/projects/${project.id}/members/${m.userId}`, { opId: newOpId(), expectedVersion: m.version, patch: { role } });
      await refresh();
    } catch (e) {
      fail(e);
      await refresh();
    }
  }

  const [removing, setRemoving] = useState<string | null>(null);
  async function remove(m: ProjectMemberDto, transfer?: Transfer) {
    try {
      await api.del(`/api/projects/${project.id}/members/${m.userId}`, { opId: newOpId(), transfer });
      if (m.userId === me.data?.user.id) {
        onClose();
        await navigate({ to: '/' });
      } else await refresh();
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={t('project.peopleTitle')} wide tinted>
      <div className="space-y-4" data-project-people="">
        {isLead && <DetailSection id="members-add" title={t('members.addHeading')} icon={Users}>
          {isLead && <TeamHints snapshot={snapshot} open={open} onImport={(id) => setImporting(id)} />}
          {isLead && <p className="text-xs text-zinc-500">{t('teamImport.explain')}</p>}
          {isLead && (
            <div className="grid min-w-0 grid-cols-1 gap-3">
              {candidates.length > 0 ? <Select aria-label={t('project.addPerson')} className="min-w-0 w-full" value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">{candidates.length ? t('project.addPersonPick') : t('project.everyoneIn')}</option>
                {candidates.map((c) => (
                  <option key={c.userId} value={c.userId}>
                    {c.name} ({c.email})
                  </option>
                ))}
              </Select> : <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('project.everyoneIn')}</p>}
              {candidates.length > 0 && <Button variant="primary" className="justify-self-start" onClick={() => void add()} disabled={!pick}>
                {t('project.addPerson')}
              </Button>}
              {/* Audit 0.36 F10: before adding say what the person sees afterwards */}
              {pick && (
                <div className="basis-full">
                  <ShareSummary
                    rows={[
                      [t('share.sum.who'), t('share.sum.whoMember', { name: candidates.find((c) => c.userId === pick)?.name ?? '' })],
                      [t('share.sum.what'), hiddenAreas.length ? t('share.sum.whatMemberHidden', { areas: hiddenAreas.join(', ') }) : t('share.sum.whatMember')],
                      [t('share.sum.can'), t('share.sum.canMember')],
                      [t('share.sum.until'), t('share.sum.untilAccess')],
                    ]}
                  />
                </div>
              )}
              {importing === false && (
                <Button variant="secondary" onClick={() => setImporting('')}>
                  <Users className="size-4" aria-hidden />
                  {t('teamImport.open')}
                </Button>
              )}
            </div>
          )}
          {me.data?.workspaces.find(w => w.id === project.workspaceId)?.role === 'admin'
            ? <details className="space-y-3"><summary className="cursor-pointer py-2 font-medium">{t('members.newInvite')}</summary>
              <InvitationForm workspaceId={project.workspaceId} projectId={project.id} /></details>
            : <p className="text-sm">{t('members.inviteAdmins', { names: wsMembers.data?.items.filter(m => !m.suspended && m.role === 'admin').map(m => m.name).join(', ') || t('ws.role.admin') })}</p>}
          {isLead && importing !== false && <TeamImport key={importing} snapshot={snapshot} initialTeam={importing || undefined} onClose={() => setImporting(false)} />}
        </DetailSection>}
        {isLead && open && <PendingMembers projectId={project.id} />}
        <DetailSection id="members-current" title={t('members.currentHeading', { n: people.length })} icon={Users}>
          <ul className="space-y-4">
            {people.map((m) => {
              const self = m.userId === me.data?.user.id;
              return (
                <li key={m.userId} className="flex min-w-0 flex-wrap items-center gap-2 rounded-2xl border border-zinc-200 bg-white p-3 shadow-sm dark:border-zinc-700 dark:bg-zinc-950" data-project-member={m.userId}>
                  <div className="mb-2 flex min-w-0 basis-full items-start gap-3">
                  <Avatar name={m.name} src={m.image ?? null} size="lg" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 break-words font-medium">
                      <span>{m.name}</span>
                      {self && <span className="text-sm font-normal text-zinc-500">({t('ws.you')})</span>}
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${m.role === 'lead' ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent-text)]' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}`} data-member-role={m.role}>
                        {t(m.role === 'lead' ? 'project.role.lead' : 'project.role.member')}
                      </span>
                      {m.profile && (
                        <span className="ml-2 inline-block rounded-full border border-amber-300 px-2 text-xs font-normal text-amber-800 dark:border-amber-700 dark:text-amber-300" data-profile-badge="">
                          {t('profile.badge')}
                        </span>
                      )}
                    </div>
                    {m.email && <div className="break-all text-sm text-zinc-500">{m.email}</div>}
                    {lastDay.has(m.userId) && (
                      <div className="flex items-center gap-1 text-xs text-zinc-500" data-member-active="">
                        <Activity className="size-3" aria-hidden /> {lastDay.get(m.userId) === todayIso() ? t('lobby.activeToday') : t('lobby.activeOn', { date: formatDue(lastDay.get(m.userId)!) })}
                      </div>
                    )}
                    {m.profile && isLead && <div className="text-xs text-zinc-600 dark:text-zinc-400">{profileSentence(m.profile, memberToolChoices(project.tools))}</div>}
                    {/* ADR 0103: Coordinate area (area management) visible by name */}
                    {snapshot.areas.some((a) => a.members.some((x) => x.userId === m.userId && x.role === 'lead')) && m.role !== 'lead' && (
                      <div className="text-xs text-zinc-600 dark:text-zinc-400" data-coordinates="">
                        {t('coord.badge', { areas: snapshot.areas.filter((a) => a.members.some((x) => x.userId === m.userId && x.role === 'lead')).map((a) => a.name).join(', ') })}
                      </div>
                    )}
                  </div>
                  </div>
                  {isLead ? (
                    <Select className="min-w-0 max-w-full" aria-label={t('ws.inviteRole')} value={m.role} onChange={(e) => void setRole(m, e.target.value as ProjectMemberDto['role'])}>
                      <option value="member">{t('project.role.member')}</option>
                      <option value="lead">{t('project.role.lead')}</option>
                    </Select>
                  ) : null}
                  {isLead && m.role === 'member' && (
                    <label className="flex min-h-11 max-w-full items-center gap-2 text-sm">
                      <input type="checkbox" checked={!!m.manageTools} disabled={!!m.profile}
                        aria-label={t('members.manageToolsFor', { name: m.name })}
                        onChange={e => void setToolPermission(m, e.target.checked)} />
                      <span>{t('members.manageTools')}
                        <span className="block text-xs text-zinc-500">{t(m.profile ? 'members.manageToolsLimited' : 'members.manageToolsHint')}</span>
                      </span>
                    </label>
                  )}
                  {isLead && m.role === 'member' && (
                    <Button variant="ghost" onClick={() => setProfiling(profiling === m.userId ? null : m.userId)} aria-expanded={profiling === m.userId} aria-label={t('profile.of', { name: m.name })}>
                      {t('profile.open')}
                    </Button>
                  )}
                  {isLead && m.role === 'member' && snapshot.areas.length > 0 && (
                    <Button variant="ghost" onClick={() => setCoordinating(coordinating === m.userId ? null : m.userId)} aria-expanded={coordinating === m.userId} data-coord-open={m.userId}>
                      {t('coord.open')}
                    </Button>
                  )}
                  {(isLead || self) && (
                    <Button variant="ghost" onClick={() => setWhy(why === m.userId ? null : m.userId)} aria-expanded={why === m.userId} data-why-open={m.userId} aria-label={t('why.of', { name: m.name })}>
                      {t(self ? 'why.self' : 'why.open')}
                    </Button>
                  )}
                  {(isLead || (self && !isGuest)) && (
                    <Button variant="danger" onClick={() => setRemoving(removing === m.userId ? null : m.userId)} aria-expanded={removing === m.userId} data-remove-open={m.userId}>
                      {self ? t('project.leave') : t('project.remove')}
                    </Button>
                  )}
                  {/* ADR 0169 (W4): deliberate rights change with preview of responsibilities and contributions */}
                  {removing === m.userId && <RemovalPreview projectId={project.id} member={m} self={self} members={people} onConfirm={async transfer => { const ok = await remove(m, transfer); if (ok) setRemoving(null); return ok; }} onCancel={() => setRemoving(null)} />}
                  {profiling === m.userId && <ProfileEditor projectId={project.id} member={m} onDone={() => (setProfiling(null), void refresh())} projectTools={project.tools} />}
                  {coordinating === m.userId && <Coordinate areas={snapshot.areas} member={m} />}
                  {why === m.userId && <WhyAccess projectId={project.id} userId={m.userId} />}
                </li>
              );
            })}
          </ul>
        </DetailSection>
        {isLead ? (
          <>
            <GuestAdmin snapshot={snapshot} open={open} onRemove={(m) => void remove(m)} request={request} />
            {/* N01: via project links Joined – managed by the link (Share › project by link) */}
            {guests.some((g) => g.viaLink) && (
              <section className="sheet-surface space-y-2" aria-label={t('members.viaLink')} data-link-members="">
                <h3 className="font-medium">{t('members.viaLink')}</h3>
                <p className="text-sm text-zinc-500">{t('members.viaLinkHint')}</p>
                <ul className="space-y-1">
                  {guests
                    .filter((g) => g.viaLink)
                    .map((g) => (
                      <li key={g.userId} className="flex items-center gap-2 text-sm">
                        <span className="min-w-0 flex-1 truncate">{g.name}</span>
                        <LinkBadge />
                        <Button variant="ghost" className="px-2" onClick={() => void remove(g)} aria-label={t('members.removeLinkGuest', { name: g.name })}>
                          {t('project.remove')}
                        </Button>
                      </li>
                    ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          guests.length > 0 && (
            <section className="sheet-surface space-y-2">
              <h3 className="text-sm font-medium">{t('guests.title')}</h3>
              <ul className="space-y-1">
                {guests.map((g) => (
                  <li key={g.userId} className="text-sm">
                    {g.name}
                    {g.viaLink && <LinkBadge />}
                    {g.userId === me.data?.user.id && <span className="text-zinc-500"> ({t('ws.you')})</span>}
                  </li>
                ))}
              </ul>
            </section>
          )
        )}
        {isGuest && project.guest && (
          <Notice>
            {t('guests.you', {
              access: t(`guests.access.${project.guest.access}`),
              scope: project.guest.wholeProject ? t('guests.wholeProject') : project.guest.tasksOnly ? t('guests.someTasks') : t('guests.someAreas'),
            })}
            {project.guest.onlyAssigned && <span className="block">{t(project.guest.ownCreated ? 'guests.youAssignedCreated' : 'guests.youAssigned')}</span>}
            {project.guest.tools ? <span className="block">{t('guests.toolsShort', { list: [t('tools.tasks'), ...project.guest.tools.map((x) => t(`tools.${x}`))].join(', ') })}</span> : project.guest.material === false && <span className="block">{t('guests.youNoMaterial')}</span>}
          </Notice>
        )}
        {isGuest && me.data && (
          <div className="space-y-2">
            <Button variant="ghost" onClick={() => setWhy(why === me.data!.user.id ? null : me.data!.user.id)} data-why-open={me.data.user.id}>
              {t('why.self')}
            </Button>
            {why === me.data.user.id && <WhyAccess projectId={project.id} userId={me.data.user.id} />}
          </div>
        )}
        {project.limits && (
          <div data-profile-you="">
            <Notice>{t('profile.you', { sentence: profileSentence(project.limits, memberToolChoices(project.tools)) })}</Notice>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** Select approval: whole project or areas (including sub-areas) */
/** P21: Release of a guest – entire project, areas or individual tasks; for this purpose “only assigned” */
type ScopeMode = 'whole' | 'areas' | 'tasks';
interface Scope {
  mode: ScopeMode;
  areaIds: string[];
  tasks: { id: string; title: string }[];
  onlyAssigned: boolean;
  /** ADR 0063 */
  ownCreated: boolean;
  /** ADR 0235: released tools (zero = all); replaces "field material" */
  tools: ToolChoice;
}
const scopeOfGuest = (g: GuestDto): Scope => ({ mode: g.wholeProject ? 'whole' : g.areaIds.length ? 'areas' : 'tasks', areaIds: g.areaIds, tasks: g.tasks, onlyAssigned: g.onlyAssigned, ownCreated: g.ownCreated, tools: toolChoiceOf(g.tools, g.material) });
const scopeValid = (s: Scope) => s.mode === 'whole' || (s.mode === 'areas' ? s.areaIds.length > 0 : s.tasks.length > 0);
/** For the server: in task mode, the tasks, otherwise individually shared tasks remain unaffected */
const scopeBody = (s: Scope) => ({
  wholeProject: s.mode === 'whole',
  areaIds: s.mode === 'areas' ? s.areaIds : [],
  onlyAssigned: s.mode === 'tasks' ? false : s.onlyAssigned,
  ownCreated: s.mode !== 'tasks' && s.onlyAssigned && s.ownCreated,
  // ADR 0235: the tool selection now also carries out “material” (no material tools)
  material: true,
  tools: s.mode === 'tasks' ? null : s.tools,
  ...(s.mode === 'tasks' ? { taskIds: s.tasks.map((x) => x.id) } : {}),
});

function ScopePicker({ projectId, areas, scope, onChange, toolChoices }: { projectId: string; areas: AreaDto[]; scope: Scope; onChange: (s: Scope) => void; toolChoices: ScopeTool[] }) {
  const tree = areaTree(areas);
  const set = (p: Partial<Scope>) => onChange({ ...scope, ...p });
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{t('guests.scope')}</legend>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="radio" checked={scope.mode === 'whole'} onChange={() => set({ mode: 'whole' })} /> {t('guests.wholeProject')}
      </label>
      {areas.length > 0 && (
        <>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="radio" checked={scope.mode === 'areas'} onChange={() => set({ mode: 'areas' })} /> {t('guests.areas')}
          </label>
          {scope.mode === 'areas' && (
            <ul className="ml-6 space-y-0.5">
              {tree.map(({ area, depth }) => (
                <li key={area.id} style={{ paddingLeft: depth * 16 }}>
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={scope.areaIds.includes(area.id)}
                      onChange={(e) => set({ areaIds: e.target.checked ? [...scope.areaIds, area.id] : scope.areaIds.filter((x) => x !== area.id) })}
                    />
                    {area.name}
                    {area.visibility === 'team' && <span className="text-xs text-zinc-500">({t('areas.teamOnly')})</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="radio" checked={scope.mode === 'tasks'} onChange={() => set({ mode: 'tasks' })} /> {t('guests.tasks')}
      </label>
      {scope.mode === 'tasks' ? (
        <div className="ml-6">
          <TaskPicker projectId={projectId} selected={scope.tasks} onChange={(tasks) => set({ tasks })} />
        </div>
      ) : (
        <>
          <label className="mt-1 flex min-h-10 items-center gap-2 border-t border-zinc-100 pt-2 text-sm dark:border-zinc-800">
            <input type="checkbox" checked={scope.onlyAssigned} onChange={(e) => set({ onlyAssigned: e.target.checked })} /> {t('guests.onlyAssigned')}
          </label>
          {scope.onlyAssigned && (
            <label className="ml-6 flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" checked={scope.ownCreated} onChange={(e) => set({ ownCreated: e.target.checked })} /> {t('guests.ownCreated')}
            </label>
          )}
          <div className="border-t border-zinc-100 pt-2 dark:border-zinc-800">
            <ToolPicker choices={toolChoices} value={scope.tools} onChange={(tools) => set({ tools })} />
          </div>
        </>
      )}
    </fieldset>
  );
}

function AccessSelect({ value, onChange, label }: { value: GuestAccess; onChange: (v: GuestAccess) => void; label: string }) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as GuestAccess)} title={t(`guests.accessHint.${value}`)}>
      {GUEST_ACCESS.map((a) => (
        <option key={a} value={a}>
          {t(`guests.access.${a}`)}
        </option>
      ))}
    </Select>
  );
}

/** ADR 0063: Access in one sentence – “May...; sees.... Material...” */
type Profile = { access: GuestAccess; onlyAssigned: boolean; ownCreated: boolean; material: boolean; intake?: 'all' | 'assigned'; tools?: ScopeTool[] | null };
/** ADR 0236: Material visible when not switched off and at least one material tool selected */
const materialOf = (p: Profile) => p.material && (!p.tools || MATERIAL_TOOLS.some((x) => p.tools!.includes(x)));
/** `choices`: Selectable tools connected in the project – only these are mentioned in the sentence (ADR 0236) */
export function profileSentence(p: Profile, choices: readonly ScopeTool[] = []) {
  const hidden = p.tools ? choices.filter((x) => !p.tools!.includes(x)) : [];
  const s = t('profile.sentence', {
    access: t(`guests.accessHint.${p.access}`),
    tasks: !p.onlyAssigned ? t('profile.tasksAll') : p.ownCreated ? t('profile.tasksOwnCreated') : t('profile.tasksOwn'),
    material: hidden.length
      ? t('profile.toolsHidden', { list: [t('tools.tasks'), ...choices.filter((x) => p.tools!.includes(x)).map((x) => t(`tools.${x}`))].join(', '), hidden: hidden.map((x) => t(`tools.${x}`)).join(', ') })
      : materialOf(p) ? t('profile.materialOn') : t('profile.materialOff'),
  });
  // ADR 0113: Entry only with “Edit” – then all visible or only assigned tasks
  if (p.access !== 'edit') return `${s} ${t('profile.intakeNone')}`;
  return `${s} ${p.intake === 'assigned' ? t('profile.intakeAssigned') : t('profile.intakeAll')}`;
}

/** ADR 0063 (G17): Member’s access profile – level, only own tasks, material; sentence shows the effect */
function ProfileEditor({ projectId, member, onDone, projectTools }: { projectId: string; member: ProjectMemberDto; onDone: () => void; projectTools: readonly string[] }) {
  // ADR 0236: "Material from" goes to the tool selection (material tools selected out)
  const [p, setP] = useState<Profile>(() => {
    const base: Profile = member.profile ?? { access: 'edit' as GuestAccess, onlyAssigned: false, ownCreated: false, material: true, intake: 'all' };
    return { ...base, material: true, tools: toolChoiceOf(base.tools ?? null, base.material, 'member') };
  });
  const choices = memberToolChoices(projectTools);
  const [busy, setBusy] = useState(false);
  const full = p.access === 'edit' && !p.onlyAssigned && !p.tools && p.intake !== 'assigned';
  async function save(profile: typeof p | null) {
    setBusy(true);
    try {
      await api.patch(`/api/projects/${projectId}/members/${member.userId}`, { opId: newOpId(), expectedVersion: member.version, patch: { profile } });
      toast(t('profile.saved', { name: member.name }));
      onDone();
    } catch (e) {
      toast((e as Error).message, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="basis-full space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-profile-editor={member.userId}>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span>{t('profile.stage')}</span>
        <AccessSelect value={p.access} onChange={(access) => setP({ ...p, access })} label={t('profile.stage')} />
      </label>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="checkbox" checked={p.onlyAssigned} onChange={(e) => setP({ ...p, onlyAssigned: e.target.checked })} /> {t('guests.onlyAssigned')}
      </label>
      {p.onlyAssigned && (
        <label className="ml-6 flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={p.ownCreated} onChange={(e) => setP({ ...p, ownCreated: e.target.checked })} /> {t('guests.ownCreated')}
        </label>
      )}
      <ToolPicker choices={choices} value={p.tools ?? null} onChange={(tools) => setP({ ...p, tools })} name="profile-tools" kind="member" />
      {p.access === 'edit' && (
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={p.intake === 'assigned'} onChange={(e) => setP({ ...p, intake: e.target.checked ? 'assigned' : 'all' })} data-profile-intake="" /> {t('profile.intakeOnly')}
        </label>
      )}
      <p className="text-sm text-zinc-700 dark:text-zinc-300" data-profile-sentence="">
        {full ? t('profile.full') : profileSentence(p, choices)}
      </p>
      {p.onlyAssigned && !p.ownCreated && (p.access === 'edit') && <p className="text-xs text-zinc-500">{t('profile.createdHidden')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} onClick={() => void save(full ? null : p)}>
          {t('profile.save')}
        </Button>
        {member.profile && (
          <Button variant="ghost" onClick={() => void save(null)}>
            {t('profile.reset')}
          </Button>
        )}
      </div>
    </div>
  );
}

function GuestAdmin({ snapshot, open, onRemove, request }: { snapshot: ProjectSnapshotDto; open: boolean; onRemove: (m: ProjectMemberDto) => void; request?: PeopleRequest }) {
  const { project, areas, members } = snapshot;
  const q = useGuests(project.id, open);
  const [email, setEmail] = useState('');
  const [access, setAccess] = useState<GuestAccess>('comment');
  // W09: Access with end – the server ends it afterwards (no pure display)
  const [until, setUntil] = useState('');
  const [extendTo, setExtendTo] = useState<Record<string, string>>({});
  const [scope, setScope] = useState<Scope>(() =>
    request?.guestTask
      ? { mode: 'tasks', areaIds: [], tasks: [request.guestTask], onlyAssigned: false, ownCreated: false, tools: null }
      : { mode: areas.length === 0 ? 'whole' : 'areas', areaIds: [], tasks: [], onlyAssigned: false, ownCreated: false, tools: null },
  );
  // Audit 0.36 F10: from “Share → Invite Guest” directly here
  const emailRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (request?.focus !== 'guests') return;
    const id = setTimeout(() => {
      emailRef.current?.scrollIntoView({ block: 'center' });
      emailRef.current?.focus();
    }, 50);
    return () => clearTimeout(id);
  }, [request]);
  const [busy, setBusy] = useState(false);
  const [copyStatus, setCopyStatus] = useState<boolean | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const reload = () => queryClient.invalidateQueries({ queryKey: keys.project(project.id) });
  const fail = (e: unknown) => toast((e as Error).message, { kind: 'error' });
  const areaName = (id: string) => areas.find((a) => a.id === id)?.name ?? '?';
  const teamOnly = areas.filter((a) => a.visibility === 'team').map((a) => a.name);
  const toolChoices = guestToolChoices(project.tools);
  const scopeText = (g: { wholeProject: boolean; areaIds: string[]; onlyAssigned: boolean; ownCreated?: boolean; material?: boolean; tools?: ScopeTool[] | null; tasks?: { title: string }[]; taskIds?: string[] }) => {
    const n = g.tasks?.length ?? g.taskIds?.length ?? 0;
    const base = g.wholeProject ? t('guests.wholeProject') : g.areaIds.map(areaName).join(', ');
    const tasks = n ? (g.tasks ? t('guests.taskList', { titles: g.tasks.map((x) => x.title).join(', ') }) : t('guests.taskCount', { n })) : '';
    const own = g.onlyAssigned ? (g.ownCreated ? `${t('guests.onlyAssignedShort')} (${t('guests.ownCreatedShort')})` : t('guests.onlyAssignedShort')) : '';
    const choice = toolChoiceOf(g.tools ?? null, g.material !== false);
    const tools = choice ? t('guests.toolsShort', { list: toolsText(choice, toolChoices, project.order) }) : '';
    return [base, tasks, own, tools].filter(Boolean).join(' · ') || t('guests.nothing');
  };

  async function invite(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setCopyStatus(null);
    setLink(null);
    try {
      const r = await api.post<InviteGuestResultDto>(`/api/projects/${project.id}/guests`, { opId: newOpId(), email, access, taskIds: [], ...scopeBody(scope), until: until || null });
      setEmail('');
      setUntil('');
      setLink(r.acceptUrl ?? null);
      if (r.guest) toast(t('guests.added', { name: r.guest.name }));
      await reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function extend(userId: string, to: string | null) {
    try {
      await api.post(`/api/projects/${project.id}/guests/${userId}/restore`, { opId: newOpId(), until: to });
      toast(t('guests.extended'));
    } catch (e) {
      fail(e);
    }
    await reload();
  }

  async function update(g: GuestDto, patch: { access?: GuestAccess; wholeProject?: boolean; areaIds?: string[]; taskIds?: string[]; onlyAssigned?: boolean; ownCreated?: boolean; material?: boolean; tools?: ScopeTool[] | null; until?: string | null }) {
    try {
      await api.patch(`/api/projects/${project.id}/guests/${g.userId}`, { opId: newOpId(), expectedVersion: g.version, patch });
    } catch (e) {
      fail(e);
    }
    await reload();
  }

  async function withdraw(id: string) {
    try {
      await api.del(`/api/projects/${project.id}/guest-invitations/${id}`, { opId: newOpId() });
    } catch (e) {
      fail(e);
    }
    await reload();
  }

  const list = q.data?.guests ?? [];
  return (
    <DetailSection id="members-guests" title={t('guests.title')} icon={Users}>
      <p className="text-sm text-zinc-500">{t('guests.hint')}</p>
      <form onSubmit={invite} className="space-y-3">
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Input ref={emailRef} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-label={t('guests.email')} placeholder={t('guests.email')} className="min-w-0 w-full" />
          <AccessSelect value={access} onChange={setAccess} label={t('guests.access')} />
        </div>
        <ScopePicker projectId={project.id} areas={areas} scope={scope} onChange={setScope} toolChoices={toolChoices} />
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t('guests.until')}</span>
          <Input type="date" value={until} min={todayIso()} onChange={(e) => setUntil(e.target.value)} className="w-auto" aria-describedby="guest-until-hint" />
          <span id="guest-until-hint" className="text-xs text-zinc-500">{t('guests.untilHint')}</span>
        </label>
        {email.trim() && scopeValid(scope) && (
          <ShareSummary
            rows={[
              [t('share.sum.who'), t('share.sum.whoGuest', { email: email.trim() })],
              [t('share.sum.what'), scopeText({ wholeProject: scope.mode === 'whole', areaIds: scope.mode === 'areas' ? scope.areaIds : [], onlyAssigned: scope.mode !== 'tasks' && scope.onlyAssigned, ownCreated: scope.ownCreated, ...(scope.mode === 'tasks' ? { tasks: scope.tasks } : {}) })],
              // W09/ADR 0235: actually accessible tools and exceptions (areas “only for the team” always remain hidden)
              [t('share.sum.tools'), scope.mode === 'tasks' ? t('tools.tasks') : toolsText(scope.tools, toolChoices, project.order)],
              [t('share.sum.except'), teamOnly.length ? t('share.sum.exceptTeam', { areas: teamOnly.join(', ') }) : t('share.sum.exceptNone')],
              [t('share.sum.can'), `${t(`guests.access.${access}`)}: ${t(`guests.accessHint.${access}`)} – ${t('share.sum.noAdmin')}`],
              [t('share.sum.until'), until ? t('share.sum.untilDate', { date: formatDue(until) }) : t('share.sum.untilAccess')],
              [t('share.sum.growing'), scope.mode === 'whole' ? t('share.sum.growingWhole') : scope.mode === 'areas' ? t('share.sum.growingAreas') : t('share.sum.growingTasks')],
            ]}
          />
        )}
        {email.trim() && scopeValid(scope) && scope.mode !== 'tasks' && (
          <Button type="button" variant="ghost" onClick={() => window.open(`/p/${project.id}?als=${encodeURIComponent(plannedPreviewId(access, scope.mode === 'whole', scope.areaIds, toolsPreview(scope.tools)))}`, '_blank', 'noopener')} data-planned-preview="">
            <Eye className="size-4" aria-hidden /> {t('preview.plannedOpen')}
          </Button>
        )}
        <Button type="submit" variant="primary" busy={busy} disabled={!email.trim() || !scopeValid(scope)}>
          {t('guests.invite')}
        </Button>
      </form>
      {link && (
        <Notice kind="success">
          <span className="block">{t('ws.inviteLink')}</span>
          <code className="my-2 block select-all whitespace-normal break-all text-sm">{link}</code>
          <Button type="button" onClick={() => void copyText(link).then(setCopyStatus)}>
            <Copy className="size-4" aria-hidden />{t('ws.copyInviteLink')}
          </Button>
          <span role="status" className="block">{copyStatus === null ? null : t(copyStatus ? 'ws.copied' : 'ws.copyFailed')}</span>
          <span className="mt-1 block text-sm">{t('guests.manageWhere')}</span>
        </Notice>
      )}
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {list.map((g) => {
          const member = members.find((m) => m.userId === g.userId);
          return (
            <li key={g.userId} className="space-y-2 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{g.name}</div>
                  <div className="truncate text-sm text-zinc-500">
                    {g.email} · {scopeText(g)}
                  </div>
                  <label className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                    <span>{t('guests.until')}</span>
                    <Input type="date" value={g.until ?? ''} min={todayIso()} onChange={(e) => void update(g, { until: e.target.value || null })} className="w-auto py-1" aria-label={t('guests.untilOf', { name: g.name })} />
                    {!g.until && <span className="text-xs">{t('guests.unlimited')}</span>}
                  </label>
                </div>
                <AccessSelect value={g.access} onChange={(v) => void update(g, { access: v })} label={t('guests.accessOf', { name: g.name })} />
                <Button variant="ghost" onClick={() => setEditing(editing === g.userId ? null : g.userId)} aria-expanded={editing === g.userId}>
                  {t('guests.editScope')}
                </Button>
                {/* P21: this is how the guest sees the project (own tab, just read) */}
                <Button variant="ghost" onClick={() => openPreview(project.id, g.userId)} aria-label={t('preview.openFor', { name: g.name })}>
                  <Eye className="size-4" aria-hidden /> <span className="hidden sm:inline">{t('preview.open')}</span>
                </Button>
                {member && (
                  <Button variant="danger" onClick={() => onRemove(member)}>
                    {t('project.remove')}
                  </Button>
                )}
              </div>
              {editing === g.userId && <ScopePicker projectId={project.id} areas={areas} scope={scopeOfGuest(g)} onChange={(sc) => scopeValid(sc) && void update(g, scopeBody(sc))} toolChoices={toolChoices} />}
            </li>
          );
        })}
        {(q.data?.invitations ?? []).map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate">{i.email}</div>
              <div className="truncate text-sm text-zinc-500">
                {t('guests.invited')} · {t(`guests.access.${i.access}`)} · {scopeText(i)}
                {i.until ? ` · ${t('guests.untilShort', { date: formatDue(i.until) })}` : ''}
              </div>
            </div>
            <Button variant="ghost" onClick={() => void withdraw(i.id)}>
              {t('guests.withdraw')}
            </Button>
          </li>
        ))}
        {/* W10: Expired or blocked accesses – extend instead of re-invite */}
        {(q.data?.held ?? []).map((h) => (
          <li key={h.userId} className="flex flex-wrap items-center gap-2 py-2" data-held-guest={h.reason}>
            <div className="min-w-0 flex-1">
              <div className="truncate">{h.name}</div>
              <div className="truncate text-sm text-zinc-500">
                {h.reason === 'expired' ? t('guests.expired', { date: h.until ? formatDue(h.until) : '' }) : t('guests.locked')} · {t(`guests.access.${h.access}`)}
              </div>
            </div>
            {h.reason === 'expired' && (
              <>
                <Input type="date" value={extendTo[h.userId] ?? ''} min={todayIso()} onChange={(e) => setExtendTo((x) => ({ ...x, [h.userId]: e.target.value }))} className="w-auto" aria-label={t('guests.extendTo', { name: h.name })} />
                <Button variant="secondary" onClick={() => void extend(h.userId, extendTo[h.userId] || null)}>
                  {extendTo[h.userId] ? t('guests.extend') : t('guests.extendUnlimited')}
                </Button>
              </>
            )}
          </li>
        ))}
        {!list.length && !q.data?.invitations.length && !q.data?.held.length && <li className="py-2 text-sm text-zinc-500">{t('guests.none')}</li>}
      </ul>
    </DetailSection>
  );
}

/** N01: Signs for link guests – name self-specified, no verified identity */
export function LinkBadge() {
  return (
    <span title={t('linkGuest.title')} className="ml-2 inline-block rounded-full border border-zinc-300 px-2 text-xs text-zinc-500 dark:border-zinc-700">
      {t('linkGuest.badge')}
    </span>
  );
}

/** ADR 0103: all access sources and limits of a person – explained by the server (same rules as the check) */
function WhyAccess({ projectId, userId }: { projectId: string; userId: string }) {
  const q = useQuery({ queryKey: ['p', projectId, 'why', userId], queryFn: () => api.get<AccessExplanationDto>(`/api/projects/${projectId}/members/${userId}/access`) });
  return (
    <div className="basis-full space-y-1 rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800" data-why={userId}>
      {!q.data ? (
        <p className="text-zinc-500">{t('common.loading')}</p>
      ) : (
        <>
          <p className="font-medium">{q.data.summary}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {q.data.reasons.map((r, i) => (
              <li key={i} className={r.kind === 'hidden' ? 'text-zinc-500' : ''} data-why-reason={r.kind}>
                {r.text}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * ADR 0103: “Coordination area” = Area management – manages team and sub-areas of the area. Does not change the
 * project role; take back via the same switch.
 */
function Coordinate({ areas, member }: { areas: AreaDto[]; member: ProjectMemberDto }) {
  return (
    <div className="basis-full space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-coord-editor={member.userId}>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('coord.hint', { name: member.name })}</p>
      <ul className="space-y-1">
        {areaTree(areas).map(({ area: a, depth }) => {
          const role = a.members.find((x) => x.userId === member.userId)?.role;
          return (
            <li key={a.id} style={{ paddingLeft: `${depth * 1}rem` }}>
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={role === 'lead'}
                  onChange={(e) => setAreaMember(a, member.userId, e.target.checked ? 'lead' : 'member')}
                  data-coord-area={a.id}
                />
                {a.name}
                {a.visibility === 'team' && <span className="text-xs text-zinc-500">({t('coord.teamOnly')})</span>}
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** ADR 0169 (W4): what happens when you remove – numbers from the same tables as the removal itself */
type Transfer = { replacement: string; signature: string };
function RemovalPreview({ members, projectId, member, self, onConfirm, onCancel }: { projectId: string; member: ProjectMemberDto; self: boolean; members: ProjectMemberDto[]; onConfirm: (transfer?: Transfer) => Promise<boolean>; onCancel: () => void }) {
  const q = useQuery({ queryKey: ['p', projectId, 'removal', member.userId], queryFn: () => api.get<MemberRemovalDto>(`/api/projects/${projectId}/members/${member.userId}/removal`), staleTime: 0 });
  const [transfer, select] = useState<Transfer>();
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    if (!await onConfirm(transfer)) {
      select(undefined);
      await q.refetch();
      setBusy(false);
    }
  }
  const d = q.data;
  return (
    <div className="w-full space-y-2 rounded-xl border border-red-200 p-3 text-sm dark:border-red-900" data-removal-preview={member.userId}>
      <p className="font-medium">{t(self ? 'removal.titleSelf' : 'removal.title', { name: member.name })}</p>
      {!d ? (
        q.isError ? <LoadError onRetry={() => void q.refetch()} /> : <Loading><SkeletonBar className="h-4 w-3/4" /><SkeletonBar className="mt-2 h-4 w-1/2" /></Loading>
      ) : (
        <ul className="list-disc space-y-1 pl-4" data-removal-facts="">
          {d.openTasks > 0 && <li data-removal="tasks">{t('removal.tasks', { n: d.openTasks, sole: d.soleAssignee })}</li>}
          {d.pendingApprovals > 0 && <li data-removal="approvals">{t('removal.approvals', { n: d.pendingApprovals })}</li>}
          {d.upcomingShifts > 0 && <li data-removal="shifts">{t('removal.shifts', { n: d.upcomingShifts })}</li>}
          {(d.comments > 0 || d.timeEntries > 0) && <li data-removal="kept">{t('removal.kept', { comments: d.comments, time: d.timeEntries })}</li>}
          {d.viaTeams.length > 0 && <li data-removal="teams">{t('removal.teams', { teams: d.viaTeams.join(', ') })}</li>}
          <li>{t('removal.access')}</li>
        </ul>
      )}
      {d?.approvals?.map(a => <p key={a.id} data-removal-approval={a.id}>
        <strong>{a.title}</strong> · {t(!a.runId ? 'removal.reissue' : a.blockedAfterRemoval ? 'removal.substitute' : 'removal.continue')}
      </p>)}
      {!!d?.handover?.tasks.length && <>
        <details><summary>{t('removal.visible', { n: d.handover.tasks.length })}</summary>
          <ul className="max-h-40 overflow-auto">{d.handover.tasks.map(task => <li key={task.id}>{task.title}</li>)}</ul>
        </details>
        <Select data-handover="" aria-label={t('removal.transfer')} disabled={busy} value={transfer?.replacement ?? ''}
          onChange={e => select(e.target.value ? { replacement: e.target.value, signature: d.handover!.signature } : undefined)}>
          <option value="">{t('removal.skip')}</option>
          {members.filter(m => m.userId !== member.userId).map(m => <option key={m.userId} value={m.userId}>{m.name}</option>)}
        </Select>
      </>}
      {transfer && transfer.signature !== d?.handover?.signature && <Button onClick={() => select(undefined)}>{t('removal.changed')}</Button>}
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" onClick={() => void confirm()} disabled={busy || (!d && !q.isError) || (!!transfer && transfer.signature !== d?.handover?.signature)} data-removal-confirm="">
          {t(self ? 'project.leave' : transfer ? 'removal.transferConfirm' : 'project.remove')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}
