import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { AddProjectMembersResultDto, ProjectSnapshotDto, ProjectTeamDto } from '@werft/contracts';
import { t, type MessageKey, locale } from '../../i18n/index.js';
import '../../i18n/deLazy.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { ViewSkeleton } from '../../ui/Skeleton.js';
import { Button, Notice, Select } from '../../ui/ui.js';

/**
 * Audit 0.36 F02 „Personen oder Team ins Projekt holen“. Teams organisieren, Projektmitgliedschaft gibt Zugriff –
 * deshalb zeigt die Vorschau vor dem Bestätigen, wer dazukommt, in welcher Rolle und was diese Personen sehen.
 * Die Übernahme ist einmalig; neue Teammitglieder erscheinen später nur als Hinweis.
 */
const teamsKey = (pid: string) => ['p', pid, 'teams'] as const;
export const useProjectTeams = (pid: string, enabled: boolean) => useQuery({ queryKey: teamsKey(pid), queryFn: () => api.get<{ items: ProjectTeamDto[] }>(`/api/projects/${pid}/teams`), enabled });

async function addPeople(snapshot: ProjectSnapshotDto, userIds: string[], role: 'member' | 'lead', teamId?: string) {
  const opId = newOpId();
  try {
    const r = await api.post<AddProjectMembersResultDto>(`/api/projects/${snapshot.project.id}/members/bulk`, { opId, userIds, role, teamId });
    toast(t('teamImport.done', { n: r.added.length }));
  } catch (e) {
    toast((e as Error).message, { kind: 'error' });
  }
  await Promise.all([queryClient.invalidateQueries({ queryKey: keys.project(snapshot.project.id) }), queryClient.invalidateQueries({ queryKey: teamsKey(snapshot.project.id) })]);
}

/** Hinweis: einem zugeordneten Team sind Personen beigetreten, die noch nicht im Projekt sind */
export function TeamHints({ snapshot, open, onImport }: { snapshot: ProjectSnapshotDto; open: boolean; onImport: (teamId: string) => void }) {
  const q = useProjectTeams(snapshot.project.id, open);
  // Teams ändert die Verwaltung der Arbeitsgruppe (kein Live-Ereignis im Projekt): beim Öffnen frisch laden
  useEffect(() => {
    if (open) void q.refetch();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const hints = (q.data?.items ?? []).filter((x) => x.unseen.length > 0);
  if (!hints.length) return null;
  return (
    <div className="space-y-2">
      {hints.map((team) => {
        const names = team.members.filter((m) => team.unseen.includes(m.userId)).map((m) => m.name);
        return (
          <div key={team.id} role="status" className="space-y-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950/50 dark:text-amber-100">
            <p className="flex items-start gap-2">
              <Users className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">{t('teamImport.hint', { team: team.name, n: names.length, names: names.join(', ') })}</span>
            </p>
            <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => onImport(team.id)}>
              {t('teamImport.review')}
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                const opId = newOpId();
                await api.put(`/api/projects/${snapshot.project.id}/teams/${team.id}/seen`, { opId }).catch((e) => toast((e as Error).message, { kind: 'error' }));
                await queryClient.invalidateQueries({ queryKey: teamsKey(snapshot.project.id) });
              }}
            >
              {t('teamImport.dismiss')}
            </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Team auswählen, Vorschau prüfen, übernehmen */
export function TeamImport({ snapshot, initialTeam, onClose }: { snapshot: ProjectSnapshotDto; initialTeam?: string; onClose: () => void }) {
  const q = useProjectTeams(snapshot.project.id, true);
  const all = [...(q.data?.items ?? [])].sort((a, b) => Number(b.assigned) - Number(a.assigned) || a.name.localeCompare(b.name, locale));
  const [teamId, setTeamId] = useState(initialTeam ?? '');
  const [role, setRole] = useState<'member' | 'lead'>('member');
  const [busy, setBusy] = useState(false);
  const team = all.find((x) => x.id === teamId) ?? (all.length === 1 ? all[0] : undefined);
  const fresh = team?.members.filter((m) => m.status === 'new') ?? [];
  const hidden = snapshot.areas.filter((a) => a.visibility === 'team');
  if (q.isPending) return <ViewSkeleton kind="list" />;
  if (!all.length) return <Notice>{t('teamImport.noTeams')}</Notice>;
  return (
    <section aria-label={t('teamImport.title')} className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
      <h3 className="text-sm font-semibold">{t('teamImport.title')}</h3>
      <Select aria-label={t('teamImport.pick')} value={team?.id ?? ''} onChange={(e) => setTeamId(e.target.value)} className="w-full">
        <option value="">{t('teamImport.pick')}</option>
        {all.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {x.assigned ? ` · ${t('teamImport.assigned')}` : ''}
          </option>
        ))}
      </Select>
      {team && <p className="break-words text-sm text-zinc-600 dark:text-zinc-400">{team.name}{team.assigned ? ` · ${t('teamImport.assigned')}` : ''}</p>}
      {team && (
        <>
          <ul aria-label={t('teamImport.preview')} className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {team.members.map((m) => (
              <li key={m.userId} className="flex min-h-10 flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 basis-48 break-words">
                  {m.name} <span className="text-zinc-500">({m.email})</span>
                </span>
                <span className={`shrink-0 text-xs ${m.status === 'new' ? 'font-medium text-[var(--color-accent-text)]' : m.status === 'left' ? 'text-amber-800 dark:text-amber-300' : 'text-zinc-500'}`} data-team-status={m.status}>
                  {m.status === 'new' ? t(role === 'lead' ? 'teamImport.becomesLead' : 'teamImport.becomesMember') : t(`teamImport.status.${m.status}` as MessageKey)}
                </span>
              </li>
            ))}
          </ul>
          {fresh.length > 0 ? (
            <>
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <span>{t('teamImport.role')}</span>
                <Select value={role} onChange={(e) => setRole(e.target.value as 'member' | 'lead')}>
                  <option value="member">{t('project.role.member')}</option>
                  <option value="lead">{t('project.role.lead')}</option>
                </Select>
              </label>
              {/* Was die neuen Personen dürfen – vor dem Bestätigen, nicht danach */}
              <Notice>
                <span className="block">{t(role === 'lead' ? 'teamImport.accessLead' : 'teamImport.accessMember')}</span>
                {hidden.length > 0 && <span className="block">{t('teamImport.accessHidden', { areas: hidden.map((a) => a.name).join(', ') })}</span>}
                <span className="block text-xs">{t('teamImport.once')}</span>
              </Notice>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  busy={busy}
                  onClick={async () => {
                    setBusy(true);
                    await addPeople(
                      snapshot,
                      fresh.map((m) => m.userId),
                      role,
                      team.id,
                    );
                    setBusy(false);
                    onClose();
                  }}
                >
                  {t('teamImport.confirm', { n: fresh.length })}
                </Button>
                <Button variant="ghost" onClick={onClose}>
                  {t('common.cancel')}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-zinc-500">{t('teamImport.allIn')}</p>
          )}
        </>
      )}
    </section>
  );
}
