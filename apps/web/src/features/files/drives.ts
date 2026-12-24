import '../../i18n/deLazy.js';
import { useQuery } from '@tanstack/react-query';
import type { DriveKind, DriveRootDto, MyDrivesDto, ProjectDrivesDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';

/** ADR 0363: external storage in the web – shared helpers for files, profile and administration */
export const MY_DRIVES = ['me', 'drives'] as const;
export const projectDrivesKey = (projectId: string) => ['p', projectId, 'drives'] as const;

export function useMyDrives(enabled = true) {
  return useQuery({ queryKey: MY_DRIVES, queryFn: ({ signal }) => api.get<MyDrivesDto>('/api/me/drives', { signal }), enabled });
}
export function useProjectDrives(projectId: string, enabled = true) {
  return useQuery({ queryKey: projectDrivesKey(projectId), queryFn: ({ signal }) => api.get<ProjectDrivesDto>(`/api/projects/${projectId}/drives`, { signal }), enabled, staleTime: 60_000 });
}

export const kindLabel = (kind: DriveKind) => t(`drives.kind.${kind}` as MessageKey);
export function rootLabel(r: DriveRootDto) {
  if (r.name) return r.name;
  return t(`drives.root.${r.kind}` as MessageKey);
}

export function refreshDrives() {
  void queryClient.invalidateQueries({ queryKey: MY_DRIVES });
  void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'p' && q.queryKey[2] === 'drives' });
  void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'p' && q.queryKey[2] === 'remote' });
}

/**
 * Sign in at the provider in a small window. The window is opened right away (before the request), so pop-up blockers
 * let it through; when it closes, the connections are read again.
 */
export async function connectOAuth(serviceId: string, adminBody?: unknown): Promise<void> {
  const popup = window.open('about:blank', 'werft-drive', 'width=520,height=720');
  try {
    const { url } = adminBody ? await api.post<{ url: string }>(`/api/admin/drives/${serviceId}/accounts/oauth`, adminBody) : await api.post<{ url: string }>(`/api/me/drives/${serviceId}/oauth`, {});
    if (!popup || popup.closed) {
      window.location.assign(url);
      return;
    }
    popup.location.href = url;
    await new Promise<void>((resolve) => {
      const id = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(id);
          resolve();
        }
      }, 800);
    });
    refreshDrives();
    if (adminBody) void queryClient.invalidateQueries({ queryKey: ['admin', 'drives'] });
  } catch (x) {
    popup?.close();
    toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
  }
}

export const errorText = (x: unknown) => (x instanceof ApiError ? x.message : t('error.generic'));
