import { useEffect, useState } from 'react';
import type { ProjectSnapshotDto } from '@werft/contracts';
import { api, ApiError } from '../../platform/api.js';
import { rightsOf } from '../../platform/rights.js';

import { readDecision, type DecisionDraft } from '../../platform/decisionDrafts.js';

type Access = 'checking' | 'denied' | 'unavailable' | { draft: DecisionDraft | null; snapshot: ProjectSnapshotDto };

// Never hydrate from a cached project alone. Invalidate an in-flight check on disconnect.
export function useDecisionAccess(key: string, pid: string, user: string) {
  const [access, setAccess] = useState<Access>('checking');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let check: AbortController | undefined;
    function disconnect() {
      check?.abort();
      setAccess('unavailable');
    }
    async function verify() {
      if (!navigator.onLine) return disconnect();
      check?.abort();
      check = new AbortController();
      const { signal } = check;
      setAccess('checking');
      try {
        const [me, snapshot] = await Promise.all([
          api.get<{ user: { id: string } }>('/api/me', { signal }),
          api.get<ProjectSnapshotDto>('/api/projects/' + pid + '/snapshot', { signal }),
        ]);
        if (signal.aborted) return;
        const project = snapshot.project;
        const rights = rightsOf(project);
        if (me.user.id !== user || project.id !== pid || !rights.edit || rights.guest || project.limits || !project.tools.includes('approvals')) {
          setAccess('denied');
          return;
        }
        const draft = readDecision(key);
        if (draft?.areaId && !snapshot.areas.some(area => area.id === draft.areaId)) {
          setAccess('denied');
          return;
        }
        setAccess({ draft, snapshot });
      } catch (error) {
        if (!signal.aborted) setAccess(error instanceof ApiError && [401, 403, 404].includes(error.status) ? 'denied' : 'unavailable');
      }
    }
    void verify();
    window.addEventListener('offline', disconnect);
    window.addEventListener('online', verify);
    return () => {
      check?.abort();
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', verify);
    };
  }, [key, pid, user, attempt]);
  return { access, retry: () => retry(n => n + 1) };
}
