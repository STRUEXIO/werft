import { useQuery } from '@tanstack/react-query';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';

/** ADR 0103: Teams der Arbeitsgruppe (Name und Größe) – für „Fachrolle → Team“ */
export const useTeamNames = (workspaceId: string | undefined) =>
  useQuery({ queryKey: ['ws', workspaceId, 'team-names'], queryFn: () => api.get<{ items: { id: string; name: string; size: number }[] }>(`/api/workspaces/${workspaceId}/team-names`), enabled: !!workspaceId, staleTime: 60_000 });

/** Auswahl: Personen und (als eigene Gruppe) Teams mit dem Wert „team:<id>“ */
export function RoleOptions({ people, teams }: { people: { id: string; name: string }[]; teams: { id: string; name: string; size: number }[] }) {
  return (
    <>
      <optgroup label={t('role.people')}>
        {people.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </optgroup>
      {teams.length > 0 && (
        <optgroup label={t('role.teams')}>
          {teams.map((x) => (
            <option key={x.id} value={`team:${x.id}`}>
              {t('role.teamOption', { name: x.name, n: x.size })}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}
