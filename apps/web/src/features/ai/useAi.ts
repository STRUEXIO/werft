import { useQuery } from '@tanstack/react-query';
import type { AiStatusDto } from '@werft/contracts';
import { api } from '../../platform/api.js';

/** F15 (ADR 0294): whether the AI assistant is available in this project (small – the sheet loads lazily) */
export function useAiStatus(projectId: string, on: boolean) {
  return useQuery({ queryKey: ['p', projectId, 'ai'], queryFn: () => api.get<AiStatusDto>(`/api/projects/${projectId}/ai`), enabled: on, staleTime: 5 * 60_000, retry: false });
}
