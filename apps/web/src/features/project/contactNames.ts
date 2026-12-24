import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ContactNameDto } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { locale } from '../../i18n/index.js';

/**
 * ADR 0238: Contacts names for contact fields (“Person without Account”) – only names, no contact details. A
 * project cache (under the project key, so “Access changed” renews it); if a name is missing, it is reloaded
 * once.
 */
export const contactNamesKey = (projectId: string) => ['p', projectId, 'contact-names'] as const;

export function useContactNames(projectId: string, enabled = true) {
  return useQuery({
    queryKey: contactNamesKey(projectId),
    queryFn: async () => (await api.get<{ items: ContactNameDto[] }>(`/api/projects/${projectId}/contact-names`)).items,
    enabled,
    staleTime: 15_000,
  });
}

export function useContactName(projectId: string, id: string | undefined): string | null {
  const q = useContactNames(projectId, !!id);
  const name = id ? (q.data?.find((x) => x.id === id)?.name ?? null) : null;
  useEffect(() => {
    // Unknown (just created by someone else): Reload once
    if (id && q.data && !name && !q.isFetching && q.dataUpdatedAt < Date.now() - 2000) void queryClient.invalidateQueries({ queryKey: contactNamesKey(projectId) });
  }, [id, name, q.data, q.isFetching, q.dataUpdatedAt, projectId]);
  return name;
}

export const addContactName = (projectId: string, c: ContactNameDto) =>
  queryClient.setQueryData<ContactNameDto[]>(contactNamesKey(projectId), (old) => [...(old ?? []).filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name, locale)));
