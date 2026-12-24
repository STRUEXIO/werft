import { WorkspaceMark } from '../workspace/WorkspaceMark.js';
import '../../i18n/deLazy.js';
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useQueries } from '@tanstack/react-query';
import { AlertTriangle, Clock, LayoutGrid, Search, Star } from 'lucide-react';
import type { ProjectCardDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useMe } from '../../platform/queries.js';
import { rememberWorkspace } from '../../platform/lobbyWorkspace.js';
import { recentProjects } from './ProjectSwitcher.js';

type Row =
  | { kind: 'lobby'; id: string; workspaceId: string; label: string }
  | { kind: 'project'; id: string; project: ProjectCardDto };

const norm = (s: string) => s.toLocaleLowerCase(locale);
const matches = (text: string, q: string) => norm(q).split(/\s+/).filter(Boolean).every((w) => norm(text).includes(w));

/** ADR 0225: Inhalt des Wechslers – Suche, Lobby, Favoriten, zuletzt geöffnet, alle Projekte (je Arbeitsgruppe) */
export function SwitcherBody({ onClose,workspaceId }: { onClose: () => void;workspaceId?:string }) {
  const me = useMe().data;
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const here = /^\/p\/([0-9a-f-]{36})/i.exec(pathname)?.[1];
  const workspaces = (me?.workspaces ?? []).filter(w => workspaceId === undefined || w.id === workspaceId);
  const multi = workspaces.length > 1;
  const wsName = new Map(workspaces.map((w) => [w.id, w.name]));
  const cards = useQueries({ queries: workspaces.map((w) => ({ queryKey: keys.projectCards(w.id), queryFn: () => api.get<{ items: ProjectCardDto[] }>(`/api/workspaces/${w.id}/projects`) })) });
  const projects = cards.flatMap((c) => c.data?.items ?? []).filter((p) => !p.archived && (workspaceId === undefined || p.workspaceId === workspaceId));
  const loading = cards.some((c) => c.isPending);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);

  const groups = useMemo(() => {
    const byId = new Map(projects.map((p) => [p.id, p]));
    const sortName = (a: ProjectCardDto, b: ProjectCardDto) => a.name.localeCompare(b.name, locale);
    const lobby = (w: { id: string; name: string }): Row => ({ kind: 'lobby', id: `lobby:${w.id}`, workspaceId: w.id, label: multi ? t('switcher.lobbyOf', { name: w.name }) : t('switcher.lobby') });
    const row = (p: ProjectCardDto): Row => ({ kind: 'project', id: p.id, project: p });
    if (q.trim()) {
      const hits = projects.filter((p) => matches(`${p.name} ${p.key} ${multi ? wsName.get(p.workspaceId) ?? '' : ''}`, q)).sort(sortName).map(row);
      const lobbies = workspaces.filter((w) => matches(`lobby ${w.name}`, q)).map(lobby);
      return [{ id: 'hits', title: t('switcher.results'), rows: [...hits, ...lobbies] }];
    }
    const out: { id: string; title?: string; rows: Row[] }[] = [];
    out.push({ id: 'lobby', rows: workspaces.map(lobby) });
    const favorites = projects.filter((p) => p.favorite).sort(sortName);
    if (favorites.length) out.push({ id: 'fav', title: t('switcher.favorites'), rows: favorites.map(row) });
    const shown = new Set(favorites.map((p) => p.id));
    const recent = me ? recentProjects(me.user.id).map((id) => byId.get(id)).filter((p): p is ProjectCardDto => !!p && !shown.has(p.id)).slice(0, 5) : [];
    if (recent.length) out.push({ id: 'recent', title: t('switcher.recent'), rows: recent.map(row) });
    recent.forEach((p) => shown.add(p.id));
    for (const w of workspaces) {
      const rest = projects.filter((p) => p.workspaceId === w.id && !shown.has(p.id)).sort(sortName);
      if (rest.length) out.push({ id: `ws:${w.id}`, title: multi ? w.name : t('switcher.more'), rows: rest.map(row) });
    }
    return out;
  }, [q, projects.map((p) => `${p.id}:${p.favorite}:${p.name}:${p.key}:${p.workspaceId}:${p.color}:${p.overdueTasks}`).join(','), workspaces.map((w) => `${w.id}:${w.name}`).join(','), me?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const flat = groups.flatMap((g) => g.rows);
  const current = Math.min(active, Math.max(0, flat.length - 1));
  useEffect(() => {
    setActive(0);
  }, [q]);
  useEffect(() => {
    document.getElementById(`sw-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  function go(r: Row) {
    onClose();
    // erst schließen, dann wechseln: das Fenster gibt Zeiger und Fokus frei, bevor die neue Seite aufgebaut wird
    setTimeout(() => {
      if (r.kind === 'lobby') {
        if (me) rememberWorkspace(me.user.id, r.workspaceId);
        void navigate({ to: '/', search: { w: r.workspaceId } });
      } else {
        if (me) rememberWorkspace(me.user.id, r.project.workspaceId);
        void navigate({ to: '/p/$projectId', params: { projectId: r.project.id } });
      }
    }, 0);
  }
  async function toggleFavorite(p: ProjectCardDto) {
    const on = !p.favorite;
    queryClient.setQueryData<{ items: ProjectCardDto[] }>(keys.projectCards(p.workspaceId), (old) => (old ? { ...old, items: old.items.map((x) => (x.id === p.id ? { ...x, favorite: on } : x)) } : old));
    try {
      await api.put(`/api/projects/${p.id}/favorite`, { opId: newOpId(), on });
    } finally {
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(p.workspaceId) });
    }
  }
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (flat.length) setActive((current + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = flat[current];
      if (r) go(r);
    }
  }

  let index = -1;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {workspaceId !== undefined && <p className="border-b border-zinc-200 px-4 py-2 text-sm break-words text-zinc-500 dark:border-zinc-800" data-switcher-scope="">{workspaces[0] ? t('switcher.workspaceScope',{name:workspaces[0].name}) : t('switcher.workspaceUnavailable')}</p>}
      <div className="flex items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <Search className="size-5 shrink-0 text-zinc-400" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="switcher-list"
          aria-activedescendant={flat.length ? `sw-${current}` : undefined}
          aria-label={t('switcher.search')}
          placeholder={t('switcher.search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          className="min-h-14 min-w-0 flex-1 bg-transparent text-base outline-none"
          data-switcher-search=""
        />
      </div>
      <div id="switcher-list" role="listbox" aria-label={t('switcher.title')} className="min-h-0 flex-1 overflow-y-auto p-2">
        {!flat.length && <p className="px-3 py-6 text-center text-sm text-zinc-500">{loading ? t('common.loading') : t('switcher.empty')}</p>}
        {groups.map((g) => (
          <div key={g.id} role="group" aria-label={g.title ?? t('switcher.lobby')} data-switcher-group={g.id}>
            {g.title && (
              <div className="flex items-center gap-2 px-3 pt-3 pb-1 text-xs font-medium tracking-wide text-zinc-500 uppercase">
                {g.id === 'fav' ? <Star className="size-3.5" aria-hidden /> : g.id === 'recent' ? <Clock className="size-3.5" aria-hidden /> : g.id.startsWith('ws:') ? <WorkspaceMark workspaceId={g.id.slice(3)} size="size-6" /> : <LayoutGrid className="size-3.5" aria-hidden />}
                {g.title}
              </div>
            )}
            {g.rows.map((r) => {
              index++;
              const i = index;
              if (r.kind === 'lobby')
                return (
                  <div key={r.id} id={`sw-${i}`} role="option" aria-selected={i === current} onMouseMove={() => setActive(i)} onClick={() => go(r)} data-switcher-lobby={r.workspaceId} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm font-medium aria-selected:bg-zinc-100 dark:aria-selected:bg-zinc-800">
                    <WorkspaceMark workspaceId={r.workspaceId} size="size-6" />
                    <span className="min-w-0 flex-1 truncate">{r.label}</span>
                  </div>
                );
              const p = r.project;
              return (
                <div key={`${g.id}:${p.id}`} id={`sw-${i}`} role="option" aria-selected={i === current} onMouseMove={() => setActive(i)} onClick={() => go(r)} data-switcher-project={p.id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-1 text-sm aria-selected:bg-zinc-100 dark:aria-selected:bg-zinc-800">
                  <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: p.color ?? 'var(--color-accent)' }} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${p.id === here ? 'font-semibold' : ''}`}>{p.name}</span>
                    {multi && <span className="block truncate text-xs text-zinc-500">{wsName.get(p.workspaceId)}</span>}
                  </span>
                  {p.overdueTasks > 0 && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-red-700 dark:text-red-400" title={t('switcher.overdue', { n: p.overdueTasks })}>
                      <AlertTriangle className="size-3.5" aria-hidden />
                      <span className="max-sm:sr-only">{t('switcher.overdueShort')}</span>
                    </span>
                  )}
                  {p.id === here && <span className="shrink-0 text-xs text-zinc-500">{t('switcher.current')}</span>}
                  <button
                    type="button"
                    aria-label={t(p.favorite ? 'switcher.unfavorite' : 'switcher.favorite', { name: p.name })}
                    aria-pressed={p.favorite}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFavorite(p);
                    }}
                    className="grid size-9 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-200 hover:text-amber-500 dark:hover:bg-zinc-700"
                    data-switcher-star=""
                  >
                    <Star className={`size-4 ${p.favorite ? 'fill-amber-400 text-amber-500' : ''}`} aria-hidden />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p className="border-t border-zinc-200 px-4 py-2 text-xs text-zinc-500 max-sm:hidden dark:border-zinc-800">{t('switcher.hint')}</p>
    </div>
  );
}
