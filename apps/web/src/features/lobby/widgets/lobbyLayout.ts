import { useQuery } from '@tanstack/react-query';
import type { LobbyGreetingDto, LobbyLayout, LobbyLayoutDto, LobbyWidget } from '@werft/contracts';
import { api } from '../../../platform/api.js';
import { queryClient } from '../../../platform/queries.js';

/** ADR 0332: Arrangement of the lobby (own, otherwise specified by the workspace) – under ['ws', id], so that lobby actions refresh them with */
export const lobbyKey = (workspaceId: string) => ['ws', workspaceId, 'lobby'] as const;
export const useLobbyLayout = (workspaceId: string) => useQuery({ queryKey: lobbyKey(workspaceId), queryFn: () => api.get<LobbyLayoutDto>(`/api/workspaces/${workspaceId}/lobby`), staleTime: 60_000 });
export const useLobbyGreeting = (workspaceId: string, on: boolean) =>
  useQuery({ queryKey: [...lobbyKey(workspaceId), 'greeting'], queryFn: () => api.get<LobbyGreetingDto>(`/api/workspaces/${workspaceId}/lobby/greeting`), enabled: on, staleTime: 30 * 60_000, retry: false });

function settle(workspaceId: string, dto: LobbyLayoutDto) {
  queryClient.setQueryData(lobbyKey(workspaceId), dto);
  void queryClient.invalidateQueries({ queryKey: [...lobbyKey(workspaceId), 'greeting'] });
  return dto;
}
export const saveLobby = async (workspaceId: string, layout: LobbyLayout) => settle(workspaceId, await api.put<LobbyLayoutDto>(`/api/workspaces/${workspaceId}/lobby`, { layout }));
export const resetLobby = async (workspaceId: string) => settle(workspaceId, await api.del<LobbyLayoutDto>(`/api/workspaces/${workspaceId}/lobby`));
export const saveLobbyDefault = async (workspaceId: string, layout: LobbyLayout | null) =>
  settle(workspaceId, layout ? await api.put<LobbyLayoutDto>(`/api/workspaces/${workspaceId}/lobby/default`, { layout }) : await api.del<LobbyLayoutDto>(`/api/workspaces/${workspaceId}/lobby/default`));

export const inZone = (layout: LobbyLayout | undefined, zone: LobbyWidget['zone']) => (layout?.widgets ?? []).filter((w) => w.zone === zone);
