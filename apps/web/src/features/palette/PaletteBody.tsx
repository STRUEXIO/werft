import '../../i18n/deLazy.js';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { TOOL_ICONS } from '../project/toolIcons.js';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useQueries } from '@tanstack/react-query';
import { Bell, CheckSquare, FileText, Folder, Keyboard, LayoutGrid, Search, Sun, NotebookText, MessagesSquare, SlidersHorizontal } from 'lucide-react';
import { hasOperators } from '../search/operators.js';
import type { ProjectCardDto } from '@werft/contracts';
import { t, locale } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { keys, useMe, useSearch } from '../../platform/queries.js';
import { homeRoute } from '../project/home.js';
import { openInbox, useContextActions } from './CommandPalette.js';

/** Contents of the command palette and keyboard help – loaded only when opened (Startpackage, ADR 0175) */
interface Item {
  id: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  run: () => void;
}

function matches(text: string, q: string): boolean {
  const hay = text.toLocaleLowerCase(locale);
  return q
    .toLocaleLowerCase(locale)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export function PaletteBody({ onClose, onHelp, initialQuery }: { onClose: () => void; onHelp: () => void; initialQuery: string }) {
  const [q, setQ] = useState(initialQuery);
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const context = useContextActions();
  const me = useMe().data;
  const cards = useQueries({
    queries: (me?.workspaces ?? []).map((w) => ({
      queryKey: keys.projectCards(w.id),
      queryFn: () => api.get<{ items: ProjectCardDto[] }>(`/api/workspaces/${w.id}/projects`),
    })),
  });
  const projects = cards.flatMap((c) => c.data?.items ?? []);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(id);
  }, [q]);
  // Audit F16: in the project, the palette first searches “In this project” (island); “Everywhere” is a click
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const here = /^\/p\/([0-9a-f-]{36})/i.exec(pathname)?.[1];
  const hereName = here ? cards.flatMap((c) => c.data?.items ?? []).find((p) => p.id === here)?.name : undefined;
  const [everywhere, setEverywhere] = useState(false);
  const scoped = !!here && !everywhere;
  const found = useSearch(debounced, scoped ? here : undefined);
  const openFullSearch = () => { onClose(); if(scoped && here) void navigate({to:'/p/$projectId/suche',params:{projectId:here},search:{q:q.trim()}}); else void navigate({to:'/suche',search:{q:q.trim()}}); };

  const items = useMemo(() => {
    const go = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const out: { group: string; items: Item[] }[] = [];
    // 0.313: “typ:task due:this week...” → straight into the full search with these filters
    if (hasOperators(q)) out.push({ group: t('palette.filterGroup'), items: [{ id: 'filter:search', label: t('palette.filterSearch'), detail: q.trim(), icon: <SlidersHorizontal className="size-4" />, run: openFullSearch }] });
    const filter = (list: Item[], extra: (i: Item) => string = () => '') => (q ? list.filter((i) => matches(`${i.label} ${i.detail ?? ''} ${extra(i)}`, q)) : list);
    const ctx = filter(
      context.map((a) => ({ id: `ctx:${a.id}`, label: a.label, detail: a.hint, icon: a.icon ?? <CheckSquare className="size-4" />, run: go(a.run) })),
      (i) => context.find((a) => `ctx:${a.id}` === i.id)?.keywords ?? '',
    );
    if (ctx.length) out.push({ group: t('palette.here'), items: ctx });
    const nav = filter([
      { id: 'nav:heute', label: t('myday.title'), icon: <Sun className="size-4" />, run: go(() => void navigate({ to: '/heute' })) },
      { id: 'nav:lobby', label: t('lobby.title'), icon: <LayoutGrid className="size-4" />, run: go(() => void navigate({ to: '/' })) },
      { id: 'nav:inbox', label: t('inbox.title'), icon: <Bell className="size-4" />, run: go(openInbox) },
      { id: 'nav:keys', label: t('keys.title'), detail: '?', icon: <Keyboard className="size-4" />, run: go(onHelp) },
    ]);
    if (nav.length) out.push({ group: t('palette.go'), items: nav });
    // Projects: without search word the last active, otherwise the hits from the loaded cards
    const projectItems = projects
      .filter((p) => !p.archived && (!q || matches(p.name, q)))
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
      .slice(0, q ? 8 : 5)
      .map((p) => ({ id: `p:${p.id}`, label: p.name, icon: <Folder className="size-4" />, run: go(() => void navigate({ to: homeRoute(p), params: { projectId: p.id } })) }));
    if (projectItems.length && !scoped) out.push({ group: t('palette.projects'), items: projectItems });
    const taskItems = (found.data?.tasks ?? []).map((x) => ({
      id: `t:${x.id}`,
      label: x.title,
      detail: `${x.key} · ${x.projectName}` + (x.completed ? ` · ${t('task.rowDone').replace(', ', '')}` : ''),
      icon: <TOOL_ICONS.tasks className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId', params: { projectId: x.projectId }, search: { aufgabe: x.id } })),
    }));
    if (taskItems.length) out.push({ group: t('palette.tasks'), items: taskItems });
    if (found.data?.comments?.length) out.push({ group: t('fullSearch.kind.comment'), items: found.data.comments.map(x => ({
      id: 'comments:' + x.id, label: x.title, detail: x.taskTitle, icon: <TOOL_ICONS.tasks className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId', params: { projectId: x.projectId }, search: { aufgabe: x.taskId, aufgabenbereich: 'kommentare' } })),
    })) });
    if (found.data?.decisions?.length) out.push({ group: t('fullSearch.kind.decision'), items: found.data.decisions.map(x => ({
      id: 'decisions:' + x.id, label: x.title, detail: hereName, icon: <TOOL_ICONS.approvals className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/freigaben', params: { projectId: x.projectId }, search: { entscheidung: x.id } })),
    })) });
    if (found.data?.approvals?.length) out.push({ group: t('tools.approvals'), items: found.data.approvals.map(x => ({
      id: 'approvals:' + x.id, label: x.title, detail: hereName, icon: <TOOL_ICONS.approvals className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/freigaben', params: { projectId: x.projectId }, search: {}, hash: 'abnahme-' + x.id })),
    })) });
    if (found.data?.events?.length) out.push({ group: t('tools.events'), items: found.data.events.map(x => ({
      id: 'events:' + x.id, label: x.title, detail: x.projectName, icon: <TOOL_ICONS.events className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/termine', params: { projectId: x.projectId }, search: { termin: x.id } })),
    })) });
    if (found.data?.contacts?.length) out.push({ group: t('fullSearch.kind.contact'), items: found.data.contacts.map(x => ({
      id: 'contacts:' + x.id, label: x.title, detail: x.projectName, icon: <TOOL_ICONS.people className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/personen', params: { projectId: x.projectId }, search: { kontakt: x.id } })),
    })) });
    // Files of the project filing (P11): opens the preview in the correct folder
    const fileItems = (found.data?.files ?? []).map((x) => ({
      id: `f:${x.id}`,
      label: x.name,
      detail: x.projectName,
      icon: <TOOL_ICONS.files className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/dateien', params: { projectId: x.projectId }, search: { ...(x.folderId ? { ordner: x.folderId } : {}), datei: x.id } })),
    }));
    if (fileItems.length) out.push({ group: t('palette.files'), items: fileItems });
    // Pages of notes (P12): hits in the title or text (then with a cutout)
    const pageItems = (found.data?.pages ?? []).map((x) => ({
      id: `n:${x.id}`,
      label: x.title,
      detail: x.excerpt ? `${x.projectName} · …${x.excerpt.replace(/\s+/g, ' ').trim()}…` : x.projectName,
      icon: <TOOL_ICONS.docs className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/notizen', params: { projectId: x.projectId }, search: { seite: x.id } })),
    }));
    if (pageItems.length) out.push({ group: t('palette.pages'), items: pageItems });
    // Topics of the talks (P13)
    const topicItems = (found.data?.topics ?? []).map((x) => ({
      id: `g:${x.id}`,
      label: x.title,
      detail: x.projectName + (x.resolved ? ` · ${t('talk.resolvedShort')}` : ''),
      icon: <TOOL_ICONS.talk className="size-4" />,
      run: go(() => void navigate({ to: '/p/$projectId/gespraeche', params: { projectId: x.projectId }, search: { thema: x.id } })),
    }));
    if (topicItems.length) out.push({ group: t('palette.topics'), items: topicItems });
    const journalItems = (found.data?.journal ?? []).map(x => ({ id: `journal:${x.id}`, label: x.title, detail: x.projectName, icon: <TOOL_ICONS.journal className="size-4" />, run: go(() => void navigate({ to: '/p/$projectId/journal', params: { projectId: x.projectId }, search: { eintrag: x.id } })) }));
    if (journalItems.length) out.push({ group: t('tools.journal'), items: journalItems });
    // 0.315: Votes
    const pollItems = (found.data?.polls ?? []).map(x => ({ id: `poll:${x.id}`, label: x.title, detail: x.closed ? `${x.projectName} · ${t('palette.pollClosed')}` : x.projectName, icon: <TOOL_ICONS.polls className="size-4" />, run: go(() => void navigate({ to: '/p/$projectId/abstimmungen', params: { projectId: x.projectId }, search: { abstimmung: x.id } })) }));
    if (pollItems.length) out.push({ group: t('tools.polls'), items: pollItems });
    return out;
  }, [q, context, projects.map((p) => p.id).join(','), found.data, scoped]); // eslint-disable-line react-hooks/exhaustive-deps

  const flat = items.flatMap((g) => g.items);
  const current = Math.min(active, Math.max(0, flat.length - 1));
  useEffect(() => setActive(0), [q]);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!flat.length) return;
      setActive((current + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      flat[current]?.run();
    }
  }

  useEffect(() => {
    document.getElementById(`pal-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  let index = -1;
  return (
    <div>
      <div className="flex items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <Search className="size-5 shrink-0 text-zinc-400" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={flat.length ? `pal-${current}` : undefined}
          aria-label={t('palette.placeholder')}
          placeholder={t('palette.placeholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          className="min-h-14 flex-1 bg-transparent text-base outline-none"
        />
      </div>
      {here && (
        <div role="radiogroup" aria-label={t('palette.scope')} className="flex items-center gap-1 border-b border-zinc-200 px-3 py-2 text-sm dark:border-zinc-800">
          {[
            [false, hereName ? t('palette.scopeProjectNamed', { name: hereName }) : t('palette.scopeProject')],
            [true, t('palette.scopeAll')],
          ].map(([all, label]) => (
            <button
              key={String(all)}
              type="button"
              role="radio"
              aria-checked={everywhere === all}
              onClick={() => setEverywhere(all as boolean)}
              className="min-h-9 max-w-[60%] truncate rounded-full px-3 text-zinc-600 aria-checked:bg-zinc-900 aria-checked:text-white dark:text-zinc-300 dark:aria-checked:bg-zinc-100 dark:aria-checked:text-zinc-900"
            >
              {label as string}
            </button>
          ))}
        </div>
      )}
      <div id="palette-list" role="listbox" className="max-h-[60vh] overflow-y-auto p-2">
        {flat.length === 0 && <p className="px-3 py-6 text-center text-sm text-zinc-500">{debounced.length >= 2 && found.isFetching ? t('common.loading') : t('palette.empty')}</p>}
        {items.map((g) => (
          <div key={g.group} role="group" aria-label={g.group}>
            <div className="px-3 pt-2 pb-1 text-xs font-medium text-zinc-500">{g.group}</div>
            {g.items.map((i) => {
              index++;
              const me = index;
              return (
                <div
                  key={i.id}
                  id={`pal-${me}`}
                  role="option"
                  aria-selected={me === current}
                  onMouseMove={() => setActive(me)}
                  onClick={i.run}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm aria-selected:bg-zinc-100 dark:aria-selected:bg-zinc-800"
                >
                  <span className="text-zinc-500" aria-hidden>
                    {i.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{i.label}</span>
                  {i.detail && <span className="max-w-[45%] shrink-0 truncate text-xs text-zinc-500">{i.detail}</span>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <button type="button" data-open-full-search="" onClick={openFullSearch} className="flex min-h-11 w-full items-center gap-2 border-t border-zinc-200 px-4 py-3 text-left text-sm hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-800"><Search className="size-4" aria-hidden />{!scoped && q.trim() && !flat.length ? t('fullSearch.moreContents') : t('fullSearch.openPage')}</button>
    </div>
  );
}

const SHORTCUT_GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'keys.global',
    keys: [
      ['Strg/⌘ + K', 'keys.palette'],
      ['Strg/⌘ + J', 'keys.switcher'],
      ['?', 'keys.help'],
      ['Strg/⌘ + Z', 'keys.undo'],
    ],
  },
  {
    title: 'keys.list',
    keys: [
      ['↑ ↓ / j k', 'keys.move'],
      ['Leertaste / x', 'keys.done'],
      ['Enter', 'keys.open'],
      ['F2 / e', 'keys.rename'],
      ['f', 'keys.due'],
      ['z', 'keys.people'],
      ['u', 'keys.subtasks'],
      ['c', 'keys.checklist'],
      ['h', 'keys.pin'],
      ['Alt + ↑ ↓', 'keys.reorder'],
      ['Entf', 'keys.delete'],
      ['n', 'keys.new'],
    ],
  },
  {
    title: 'keys.board',
    keys: [
      ['← → ↑ ↓', 'keys.move'],
      ['Alt + ← →', 'keys.column'],
      ['Alt + ↑ ↓', 'keys.reorder'],
    ],
  },
  {
    title: 'keys.comment',
    keys: [
      ['Strg/⌘ + Enter', 'keys.send'],
      ['@', 'keys.mention'],
    ],
  },
];

export function ShortcutList() {
  return (
    <div className="mt-3 space-y-4">
      {SHORTCUT_GROUPS.map((g) => (
        <section key={g.title}>
          <h3 className="mb-1 text-sm font-semibold">{t(g.title as never)}</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {g.keys.map(([k, label]) => (
              <div key={k + label} className="contents">
                <dt>
                  <kbd className="rounded border border-zinc-300 bg-zinc-50 px-2 py-0.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-800">{k}</kbd>
                </dt>
                <dd className="text-zinc-600 dark:text-zinc-400">{t(label as never)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
