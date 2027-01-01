import { useEffect, useState } from 'react';
import { TASK_IMPORT_MAX, type ParsedTaskImport } from '@werft/domain';
import { api } from '../../platform/api.js';

interface Match { externalId: string; id: string; title: string; version: number; dueDate: string | null }
type Action = 'skip' | 'copy' | 'update';
interface Review {
  parsed: ParsedTaskImport;
  projectId: string;
  matches: Map<string, Match>;
  actions: Map<string, Action>;
  failed?: boolean;
}

export function useImportMatches(projectId: string, parsed: ParsedTaskImport | null, guest: boolean) {
  const [review, setReview] = useState<Review>();
  const check = !guest && parsed && (parsed.source === 'jira' || parsed.source === 'asana') &&
    parsed.plan.tasks.length <= TASK_IMPORT_MAX && parsed.plan.tasks.some(t => !!t.externalId);
  useEffect(() => {
    if (!check || !parsed) { setReview(undefined); return; }
    let active = true;
    const ids = parsed.plan.tasks.flatMap(t => t.externalId ? [t.externalId] : []);
    const init = { parsed, projectId, actions: new Map<string, Action>() };
    api.post<{ items: Match[] }>(`/api/projects/${projectId}/tasks/import/matches`, { source: parsed.source, ids })
      .then(({ items }) => {
        if (active) setReview({ ...init, matches: new Map(items.map(m => [m.externalId, m])),
          failed: new Set(ids).size !== ids.length || new Set(items.map(m => m.externalId)).size !== items.length });
      }).catch(() => {
        if (active) setReview({ ...init, matches: new Map(), failed: true });
      });
    return () => { active = false; };
  }, [check, parsed, projectId]);
  const current = check && review?.parsed === parsed && review.projectId === projectId ? review : undefined;
  const rows = parsed?.plan.tasks.flatMap(task => {
    const old = task.externalId && current?.matches.get(task.externalId);
    const action: Action = current?.actions.get(task.key) ?? 'skip';
    return old ? [{ task, old, action }] : [];
  }) ?? [];
  const decisions = new Map(rows.map(({ task, old, action }) => [task.key, { id: old.id, version: old.version, action }]));
  return {
    rows, pending: check && !current, failed: current?.failed,
    choose(key: string, action: Action) {
      if (current) setReview({ ...current, actions: new Map(current.actions).set(key, action) });
    },
    tasks: parsed?.plan.tasks.map(task => ({ ...task, match: decisions.get(task.key) })) ?? [],
  };
}
