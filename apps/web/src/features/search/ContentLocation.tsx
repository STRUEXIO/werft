import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import type { SearchContentHit, SearchKind } from '@werft/contracts';
import { api } from '../../platform/api.js';
import { useMe } from '../../platform/queries.js';
import type { Tool } from '../project/Overview.js';

type Ids = { task?: string; page?: string; file?: string; folder?: string; topic?: string; journal?: string; event?: string; contact?: string; intake?: string; decision?: string; goal?: string; risk?: string; budget?: string; shift?: string };
/** The primary document owns the context; opening a task beside a note preserves that note's workspace. */
export default function ContentLocation({ projectId, tool, ids, onLocate }: { projectId: string; tool: Tool; ids: Ids; onLocate: (hit: SearchContentHit) => void }) {
  const kinds: Partial<Record<Tool, SearchKind[]>> = { tasks: ['task'], docs: ['page'], files: ['file', 'folder'], talk: ['topic'], journal: ['journal'], events: ['event'], people: ['contact'], intake: ['intake'], approvals: ['decision'], goals: ['goal', 'risk'], budget: ['budget'], resources: ['shift'] };
  const kind = kinds[tool]?.find(k => ids[k as keyof Ids]), id = kind ? ids[kind as keyof Ids] : undefined;
  const me = useMe(), navigate = useNavigate(), href = useRouterState({ select: s => s.location.href });
  const latest = useRef({ onLocate, href }); latest.current = { onLocate, href };
  const q = useQuery({ queryKey: ['full-search', 'location', me.data?.user.id, projectId, kind, id], queryFn: ({ signal }) => api.get<SearchContentHit>(`/api/search/location?project=${projectId}&kind=${kind}&id=${id}`, { signal }), enabled: !!id, staleTime: 0, gcTime: 0 });
  const hit = q.data;
  const applied=useRef('');
  useEffect(()=>{applied.current='';},[projectId,kind,id]);
  useEffect(() => {
    if (!hit) return;
    const signature=[projectId,hit.kind,hit.id,hit.areaId,hit.containerId].join(':');
    if(applied.current!==signature){applied.current=signature;latest.current.onLocate(hit);}
    const url = new URL(latest.current.href, window.location.origin);
    let changed = false;
    if (hit.kind === 'file' && (url.searchParams.get('ordner') ?? null) !== hit.containerId) {
      if (hit.containerId) url.searchParams.set('ordner', hit.containerId); else url.searchParams.delete('ordner');
      changed = true;
    }
    if (url.searchParams.has('bereich') && url.searchParams.get('bereich') !== (hit.areaId ?? 'allgemein')) { url.searchParams.set('bereich', hit.areaId ?? 'allgemein'); changed = true; }
    if (changed) void navigate({ href: url.pathname + url.search, replace: true });
  }, [hit?.id, hit?.areaId, hit?.containerId, navigate, href]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
