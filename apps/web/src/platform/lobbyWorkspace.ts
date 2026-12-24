import { useEffect } from 'react';
import { storage } from './storage.js';

const key = (userId: string) => `werft.lobby.workspace.${userId}`;
// Even with blocked browser memory, the return route is maintained in this session.
const temporary = new Map<string, string>();

export function rememberWorkspace(userId: string, workspaceId: string) {
  if (storage.set(key(userId), workspaceId)) temporary.delete(userId);
  else temporary.set(userId, workspaceId);
}

/** Links take precedence; stored identifiers never give additional access rights. */
export function lobbyWorkspace<T extends { id: string }>(list: readonly T[], userId?: string, selected?: string): T | undefined {
  const saved = userId ? temporary.get(userId) ?? storage.get<unknown>(key(userId)) : undefined;
  return list.find(w => w.id === selected) ?? list.find(w => w.id === saved) ?? list[0];
}

export function useRememberWorkspace(userId?: string, workspaceId?: string) {
  useEffect(() => {
    if (userId && workspaceId) rememberWorkspace(userId, workspaceId);
  }, [userId, workspaceId]);
}
