import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TeamDto } from '@werft/contracts';
import { api, newUuid } from '../../platform/api.js';
import { useMembers } from '../../platform/queries.js';
import { t } from '../../i18n/index.js';
import { Button, Card, Field, Input, Select, Notice } from '../../ui/ui.js';
import { Sheet } from '../../ui/Sheet.js';
import { BrandEditor } from '../admin/BrandEditor.js';
import { useSettingsSave } from '../admin/forms.js';
export function TeamsPanel({ workspaceId }: { workspaceId: string }) {
  const q = useQuery({ queryKey: ['admin', workspaceId, 'teams'], queryFn: () => api.get<{ items: TeamDto[] }>(`/api/workspaces/${workspaceId}/teams`) });
  const [edit, setEdit] = useState<TeamDto | null>(null),
    [brand, setBrand] = useState<TeamDto | null>(null),
    [archived, setArchived] = useState(false);
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t('admin.teams')}</h2>
          <Button onClick={() => setEdit({ id: newUuid(), workspaceId, name: '', version: 0, memberIds: [], projectIds: [], archived: false })}>
            {t('admin.teamNew')}
          </Button>
        </div>
        <p className="my-3 text-sm text-zinc-500">{t('admin.teamsHint')}</p>
        {q.error && <Notice kind="error">{q.error.message}</Notice>}
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-700">
          {q.data?.items
            .filter((team) => team.archived === archived)
            .map((team) => (
              <li key={team.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{team.name}</p>
                  {team.scimManaged && <span className="text-xs font-medium">{t('scim.managed')}</span>}
                  <p className="text-xs text-zinc-500">{t('admin.teamCounts', { people: team.memberIds.length, projects: team.projectIds.length })}</p>
                </div>
                <Button onClick={() => setEdit(team)}>{t('admin.edit')}</Button>
                <Button variant="ghost" onClick={() => setBrand(team)}>
                  {t('admin.appearance')}
                </Button>
              </li>
            ))}
        </ul>
        <label className="mt-4 flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          {t('admin.showArchivedTeams')}
        </label>
      </Card>
      {edit && <TeamForm key={edit.id} team={edit} onClose={() => setEdit(null)} />}
      {brand && (
        <Sheet open onClose={() => setBrand(null)} title={brand.name}>
          <BrandEditor url={`/api/workspaces/${workspaceId}/teams/${brand.id}/appearance`} />
        </Sheet>
      )}
    </div>
  );
}
function localTime(iso?: string) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function TeamForm({ team, onClose }: { team: TeamDto; onClose: () => void }) {
  const [name, setName] = useState(team.name),
    [members, setMembers] = useState(team.memberIds),
    [lead, setLead] = useState(team.leadId ?? ''),
    [deputy, setDeputy] = useState(team.deputy?.userId ?? ''),
    [from, setFrom] = useState(localTime(team.deputy?.from)),
    [until, setUntil] = useState(localTime(team.deputy?.until)),
    [projects, setProjects] = useState(team.projectIds),
    [archived, setArchived] = useState(team.archived);
  const delegated = !archived && lead && members.includes(lead) && deputy && members.includes(deputy);
  const invalid = !!delegated && !!from && !!until && !(Date.parse(from) < Date.parse(until));
  const people = useMembers(team.workspaceId);
  const all = useQuery({
    queryKey: ['admin', team.workspaceId, 'projects'],
    queryFn: () => api.get<{ items: { id: string; name: string }[] }>(`/api/workspaces/${team.workspaceId}/all-projects`),
  });
  const form = useSettingsSave(`/api/workspaces/${team.workspaceId}/teams`, team.version);
  const toggle = (items: string[], id: string) => (items.includes(id) ? items.filter((x) => x !== id) : [...items, id]);
  return (
    <Sheet open onClose={onClose} title={t('admin.teamEdit')}>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (invalid) return;
          void form.save({ id: team.id, name,
            deputy: delegated ? { userId: deputy, from: new Date(from).toISOString(), until: new Date(until).toISOString() } : null,
            leadId: !archived && lead && members.includes(lead) ? lead : null, memberIds: members, projectIds: projects, archived });
        }}
      >
        {team.scimManaged && <p className="text-sm">{t('scim.teamHint')}</p>}
        <Field label={t('admin.name')}>
          <Input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <fieldset className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
          <legend className="px-1 text-sm font-semibold">{t('admin.users')}</legend>
          {people.data?.items
            .filter((p) => !p.suspended && p.role !== 'guest')
            .map((p) => (
              <label key={p.userId} className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={members.includes(p.userId)} onChange={() => { if (p.userId === lead) setLead(''); if (p.userId === deputy || p.userId === lead) setDeputy(''); setMembers(toggle(members, p.userId)); }} />
                {p.name}
              </label>
            ))}
        </fieldset>
        {!archived && members.length > 0 && (
          <Field label={t('admin.teamLead')} hint={t('admin.teamLeadHint')}>
            <Select value={lead} onChange={e => { setLead(e.target.value); setDeputy(''); }}>
              <option value="">—</option>
              {people.data?.items.filter(p => !p.suspended && p.role !== 'guest' && members.includes(p.userId))
                .map(p => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </Select>
          </Field>
        )}
        {!archived && lead && members.length > 1 && <div className="space-y-2">
          <Field label={t('admin.deputy')} hint={t('admin.deputyHint')}>
            <Select value={deputy} onChange={e => setDeputy(e.target.value)}>
              <option value="">—</option>
              {people.data?.items.filter(p => !p.suspended && p.role !== 'guest' && p.userId !== lead && members.includes(p.userId))
                .map(p => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </Select>
          </Field>
          {deputy && <>
            <Field label={t('admin.deputyFrom')}><Input required type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} /></Field>
            <Field label={t('admin.deputyUntil')}><Input required type="datetime-local" value={until} onChange={e => setUntil(e.target.value)} /></Field>
            {invalid && <p role="alert">{t('admin.deputyInvalid')}</p>}
          </>}
        </div>}
        <fieldset className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
          <legend className="px-1 text-sm font-semibold">{t('admin.projects')}</legend>
          <p className="mb-2 text-xs text-zinc-500">{t('admin.teamAccessHint')}</p>
          {all.data?.items.map((p) => (
            <label key={p.id} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={projects.includes(p.id)} onChange={() => setProjects(toggle(projects, p.id))} />
              {p.name}
            </label>
          ))}
        </fieldset>
        {team.version > 0 && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            {t('admin.teamArchive')}
          </label>
        )}
        {form.feedback}
        <Button type="submit" variant="primary" busy={form.busy}>
          {t('common.save')}
        </Button>
      </form>
    </Sheet>
  );
}
