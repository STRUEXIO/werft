import '../../i18n/deLazy.js';
import { cloneElement, useId, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { SEARCH_ACTIONS, SEARCH_KINDS, SEARCH_TOOLS, type FullSearchResult, type SearchContentHit, type SearchOptions } from '@werft/contracts';
import { Search } from 'lucide-react';
import { Shell } from '../../app/Shell.js';
import { api } from '../../platform/api.js';
import { useMe, useProjectSnapshot } from '../../platform/queries.js';
import { realtime } from '../../platform/realtime.js';
import { t, formatWhen, type MessageKey } from '../../i18n/index.js';
import { Button, Input, Select, Notice } from '../../ui/ui.js';
import { areaChain, pathText } from '../areas/areaPath.js';
import { activityText } from '../project/activityText.js';
import { resultHref } from './resultLinks.js';
import type { SearchState } from './searchState.js';
import { applyOperators, hasOperators } from './operators.js';

import { documentHash } from './documentTarget.js';
const queryString = (state: SearchState) => new URLSearchParams(Object.entries(state).filter((entry): entry is [string, string] => !!entry[1])).toString();
function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) { const id = useId(); return <div className="flex min-w-0 flex-col gap-1 text-sm"><label htmlFor={id} className="font-medium">{label}</label>{cloneElement(children, { id })}</div>; }

export default function SearchPage({ projectId, state, onChange }: { projectId?: string; state: SearchState; onChange: (state: SearchState) => void }) {
  const me = useMe(), snapshot = useProjectSnapshot(projectId ?? '', !!projectId), navigate = useNavigate();
  const mode = state.mode === 'activities' ? 'activities' : 'contents';
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCount = Object.entries(state).filter(([k,v]) => v && k !== 'q' && k !== 'mode' &&
    !(k === 'state' && v === 'all') && !(k === 'relation' && v === 'responsible') && !(k === 'dateField' && v === 'updated')).length;
  const selectedProject = projectId ?? state.project;
  const [text, setText] = useState(state.q ?? '');
  useEffect(() => setText(state.q ?? ''), [state.q]);
  const change = (patch: SearchState) => onChange({ ...state, q: text, ...patch });
  const scope = { ...(selectedProject ? { project: selectedProject } : {}), ...(!projectId && state.workspace ? { workspace: state.workspace } : {}) };
  const optsKey = queryString(scope);
  const options = useQuery({ queryKey: ['full-search', 'options', me.data?.user.id, optsKey], queryFn: ({ signal }) => api.get<SearchOptions>('/api/search/options?' + optsKey, { signal }), gcTime: 0, staleTime: 0 });
  // 0.313: operators that arrive in the address (e.g. from the command palette) are applied once the people are known
  useEffect(() => {
    if (!options.data || !state.q || !hasOperators(state.q)) return;
    const r = applyOperators(state.q, new Date(), options.data.people);
    if (r.used) onChange({ ...state, ...r.patch, q: r.q || undefined });
  }, [state.q, !!options.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const baseKey = queryString({ workspace: state.workspace });
  const base = useQuery({ queryKey: ['full-search', 'options', me.data?.user.id, baseKey], queryFn: ({ signal }) => api.get<SearchOptions>('/api/search/options?' + baseKey, { signal }), enabled: !projectId && !!selectedProject, gcTime: 0, staleTime: 0 });
  const allOptions = selectedProject && !projectId ? base.data : options.data;
  const signature = JSON.stringify(options.data?.projects.map(p => p.id) ?? []);
  useEffect(() => {
    const stops = (options.data?.projects ?? []).map(p => realtime.subscribe({ type: 'project', id: p.id }, p.cursor));
    return () => stops.forEach(stop => stop());
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  const qs = queryString({ ...state, ...scope, mode });
  const results = useInfiniteQuery({ queryKey: ['full-search', 'results', me.data?.user.id, qs], queryFn: ({ signal, pageParam }) => api.get<FullSearchResult>('/api/search/full?' + qs + (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''), { signal }), initialPageParam: '', getNextPageParam: last => last.next ?? undefined, gcTime: 0, staleTime: 0, enabled: !options.isError && !!me.data });
  const names = new Map((options.data?.people ?? []).map(p => [p.id, p.name]));
  const areas = options.data?.areas ?? [];
  const open = (href: string, e: React.MouseEvent<HTMLAnchorElement>) => { if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { e.preventDefault(); void navigate({ href }); } };
  const link = (hit: SearchContentHit, children: ReactNode) => { const href = resultHref(hit); return <a href={href} onClick={e => open(href + documentHash(hit, state.q ?? ''), e)} className="block rounded-lg text-left outline-none hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] dark:hover:bg-zinc-800">{children}</a>; };
  const pages = results.data?.pages ?? [];
  return <Shell island={projectId ? { id: projectId, name: snapshot.data?.project.name ?? '', workspaceId: snapshot.data?.project.workspaceId, pending: !snapshot.data } : undefined} wide>
    <div className="mx-auto max-w-6xl space-y-4" data-full-search="">
      <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="flex items-center gap-2 text-2xl font-semibold"><Search className="size-6" aria-hidden />{t('fullSearch.title')}</h1>{projectId && <a className="underline" href={`/p/${projectId}`} onClick={e => open(`/p/${projectId}`, e)}>{t('fullSearch.backProject')}</a>}</div>
      <p className="text-sm text-zinc-500">{t(projectId ? 'fullSearch.projectHint' : 'fullSearch.globalHint')}</p>
      <nav aria-label={t('fullSearch.mode')} className="flex gap-2">{(['contents', 'activities'] as const).map(value => <Button key={value} aria-pressed={mode === value} variant={mode === value ? 'primary' : 'secondary'} onClick={() => change({ mode: value, action: undefined, state: undefined, relation: undefined, dateField: undefined, person: undefined })}>{t(`fullSearch.${value}`)}</Button>)}</nav>
      <form className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900" onSubmit={e => { e.preventDefault(); const r = applyOperators(text, new Date(), options.data?.people ?? []); if (r.used) setText(r.q); change({ ...r.patch, q: r.q }); }}>
        <div className="flex min-w-0 flex-wrap gap-2"><Input value={text} onChange={e => setText(e.target.value)} maxLength={200} aria-label={t('fullSearch.query')} placeholder={t('fullSearch.query')} className="min-w-0 w-full basis-full sm:flex-1" /><Button type="submit" variant="primary">{t('fullSearch.apply')}</Button><button type="button" className="min-h-11 px-2 sm:hidden" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>{t('fullSearch.filters')} ({filterCount})</button></div>
        <div className={`space-y-3 ${filtersOpen ? '' : 'hidden sm:block'}`}>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {!projectId && <><Field label={t('fullSearch.workspace')}><Select value={state.workspace ?? ''} onChange={e => change({ workspace: e.target.value || undefined, project: undefined, area: undefined, person: undefined })}><option value="">{t('fullSearch.allWorkspaces')}</option>{me.data?.workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field><Field label={t('fullSearch.project')}><Select value={state.project ?? ''} onChange={e => change({ project: e.target.value || undefined, area: undefined, person: undefined })}><option value="">{t('fullSearch.allProjects')}</option>{allOptions?.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field></>}
          {!!selectedProject && <Field label={t('fullSearch.area')}><Select value={state.area ?? ''} onChange={e => change({ area: e.target.value || undefined })}><option value="">{t('areas.all')}</option><option value="allgemein">{t('areas.general')}</option>{areas.map(a => <option key={a.id} value={a.id}>{pathText(areaChain(areas, a.id))}</option>)}</Select></Field>}
          <Field label={t('fullSearch.tool')}><Select value={state.tool ?? ''} onChange={e => change({ tool: e.target.value || undefined, kind: undefined })}><option value="">{t('fullSearch.allTools')}</option>{SEARCH_TOOLS.filter(tool => mode === 'activities' || tool !== 'project').map(tool => <option key={tool} value={tool}>{t(tool === 'project' ? 'fullSearch.projectAdministration' : `tools.${tool}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t('fullSearch.kind')}><Select value={state.kind ?? ''} onChange={e => change({ kind: e.target.value || undefined, state: undefined })}><option value="">{t('fullSearch.allKinds')}</option>{SEARCH_KINDS.filter(k => mode === 'activities' || k !== 'project').map(k => <option key={k} value={k}>{t(`fullSearch.kind.${k}`)}</option>)}</Select></Field>
          <Field label={t(mode === 'activities' ? 'fullSearch.actor' : 'fullSearch.person')}><Select value={state.person ?? ''} onChange={e => change({ person: e.target.value || undefined })}><option value="">{t('fullSearch.allPeople')}</option><option value="me">{t('fullSearch.me')}</option>{mode === 'activities' ? <option value="system">{t('fullSearch.system')}</option> : state.relation !== 'created' && <option value="none">{t('fullSearch.unassigned')}</option>}{options.data?.people.filter(p => p.id !== me.data?.user.id).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          {mode === 'contents' ? <><Field label={t('fullSearch.relation')}><Select value={state.relation ?? 'responsible'} onChange={e => change({ relation: e.target.value, person: undefined })}><option value="responsible">{t('fullSearch.responsible')}</option><option value="created">{t('fullSearch.createdBy')}</option></Select></Field><Field label={t('fullSearch.dateField')}><Select value={state.dateField ?? 'updated'} onChange={e => change({ dateField: e.target.value })}><option value="updated">{t('fullSearch.updated')}</option><option value="created">{t('fullSearch.created')}</option><option value="due">{t('fullSearch.due')}</option></Select></Field><Field label={t('fullSearch.taskState')}><Select value={state.state ?? 'all'} onChange={e => change({ state: e.target.value, kind: e.target.value === 'all' ? state.kind : 'task', tool: e.target.value === 'all' ? state.tool : 'tasks' })}><option value="all">{t('fullSearch.anyState')}</option><option value="open">{t('fullSearch.open')}</option><option value="done">{t('fullSearch.done')}</option></Select></Field></> : <Field label={t('fullSearch.action')}><Select value={state.action ?? ''} onChange={e => change({ action: e.target.value || undefined })}><option value="">{t('fullSearch.allActions')}</option>{SEARCH_ACTIONS.map(a => <option key={a} value={a}>{t(`fullSearch.action.${a}`)}</option>)}</Select></Field>}
          <Field label={t('fullSearch.from')}><Input type="date" value={state.from ?? ''} onChange={e => change({ from: e.target.value || undefined })} className="min-w-0 max-w-full" /></Field><Field label={t('fullSearch.to')}><Input type="date" value={state.to ?? ''} onChange={e => change({ to: e.target.value || undefined })} className="min-w-0 max-w-full" /></Field>
        </div>
        <p className="text-xs text-zinc-500" data-search-operators="">{t('fullSearch.operators')}</p>
        {mode === 'contents' && state.person && state.relation !== 'created' && <p className="text-xs text-zinc-500">{t('fullSearch.responsibleHint')}</p>}
        <Button type="button" onClick={() => { onChange({ mode, q: text }); }}>{t('fullSearch.reset')}</Button>
        </div>
      </form>
      <section aria-label={t('fullSearch.results')} aria-busy={results.isFetching} className="space-y-3">
        {(options.isError || results.isError) && <Notice kind="error">{t('fullSearch.failed')} <Button onClick={() => { void options.refetch(); void results.refetch(); }}>{t('fullSearch.retry')}</Button></Notice>}
        {(options.isPending || results.isPending) && <p role="status">{t('common.loading')}</p>}
        {!results.isPending && !results.isError && !options.isError && pages.every(p => !p.items.length) && <p className="rounded-xl bg-zinc-100 p-6 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300">{t('fullSearch.empty')}</p>}
        {!options.isError && !results.isError && <ul className="space-y-2">{pages.flatMap(p => p.mode === 'contents' ? p.items.map(hit => <li key={`${hit.kind}:${hit.id}`} data-search-hit={hit.id} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">{link(hit, <><p className="break-words font-medium">{hit.taskKey && <span className="mr-2 text-sm text-zinc-500">{hit.taskKey}</span>}{hit.title}</p>{hit.excerpt && <p className="mt-1 break-words text-sm">{hit.documentSheet && <b>{t('fullSearch.sheetName', { name: hit.documentSheet })} · </b>}{hit.documentSlide && <b>{t('fullSearch.slideNumber', { n: hit.documentSlide })} · </b>}{hit.documentPage && <b>{t('fullSearch.pageNumber', { n: hit.documentPage })} · </b>}{hit.excerpt}</p>}<p className="mt-1 text-sm text-zinc-500">{hit.projectName} · {t(`fullSearch.kind.${hit.kind}`)}{hit.completed === true ? ' · ' + t('fullSearch.done') : ''} · {formatWhen(hit.at)}</p></>)}</li>) : p.items.map(hit => <li key={hit.seq} data-search-activity={hit.seq} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">{hit.target ? link(hit.target, <p className="break-words">{activityText(hit, names)}</p>) : <p className="break-words">{activityText(hit, names)}</p>}<p className="mt-1 text-sm text-zinc-500">{hit.projectName} · {t(`fullSearch.kind.${hit.kind}`)} · {formatWhen(hit.createdAt)}</p></li>))}</ul>}
        {results.hasNextPage && !results.isError && <Button busy={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>{t('fullSearch.more')}</Button>}
      </section>
    </div>
  </Shell>;
}
