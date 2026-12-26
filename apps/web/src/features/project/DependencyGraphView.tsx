import '../../i18n/deLazy.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, Check, Circle, CornerDownRight, Hourglass, Plus, Workflow } from 'lucide-react';
import type { ProjectMemberDto, TaskDto, TaskListDto } from '@werft/contracts';
import { DndContext, pointerWithin, rectIntersection } from '@dnd-kit/core';
import { t } from '../../i18n/index.js';
import { useTask, useTaskTable } from '../../platform/queries.js';
import { applyOverlays, useOutboxEntries } from '../../platform/outbox.js';
import { outbox } from '../../platform/sync.js';
import { useRights } from '../../platform/rights.js';
import { taskKey } from '../../platform/taskKeys.js';
import { useExportSource } from '../../platform/viewExport.js';
import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button, Notice } from '../../ui/ui.js';
import { EmptyState, Legend, ToolHeader } from '../../ui/Tool.js';
import { LoadError, Loading } from '../../ui/Skeleton.js';
import { Dependencies } from './Dependencies.js';
import { TaskPicker } from './Guests.js';
import { changeDependencies, setCompleted } from './taskActions.js';
import { dependencyLayout, dependencyTargets } from './dependencyGraph.js';
import { GraphConnector } from './GraphConnector.js';
import { NewDependencyTask } from './NewDependencyTask.js';
import { useDragSensors } from './TaskList.js';

const ROW = 208, HEIGHT = 176, GAP = 56;
export function DependencyGraphView({ projectId, projectKey, lists, members = [], focusId, onOpen }: { projectId: string; projectKey: string; lists: TaskListDto[]; members?: ProjectMemberDto[]; focusId?: string; onOpen: (id: string) => void }) {
  const scope = lists.length <= 200 ? `&lists=${lists.map(l => l.id).join(',') || '00000000-0000-0000-0000-000000000000'}` : '';
  const q = useTaskTable(projectId, 'state=all&sort=position&dir=asc' + scope);
  const pending = useOutboxEntries(outbox, projectId);
  const rights = useRights();
  const conflictQuery = useQuery({ queryKey: ['p', projectId, 'schedule-conflicts', q.dataUpdatedAt], queryFn: () => api.get<{ items: { taskId: string; predecessorId: string; title: string; predecessorTitle: string; startDate: string | null; dueDate: string; predecessorDueDate: string }[] }>(`/api/projects/${projectId}/schedule/conflicts`), enabled: rights.edit && !rights.guest, retry: false });
  const [picked, setPicked] = useState(focusId ?? '');
  const focus = useTask(projectId, picked || focusId);
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState<{ id: string; direction: 'before' | 'after' } | null>(null);
  const sensors = useDragSensors();
  const [connecting, setConnecting] = useState('');
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [reveal, setReveal] = useState<{ from: string; to: string } | null>(null);
  const [chainTasks, setChainTasks] = useState<TaskDto[]>([]);
  const [chainLoading, setChainLoading] = useState(false);
  const [chainIncomplete, setChainIncomplete] = useState(false);
  const [centerAfterLoad, setCenterAfterLoad] = useState('');
  useEffect(() => { setPicked(focusId ?? ''); }, [focusId]);
  useEffect(() => { setChainTasks([]); setChainIncomplete(false); }, [projectId]);
  const items = useMemo(() => {
    const allowed = new Set(lists.map(l => l.id));
    const base = q.data?.pages.flatMap(p => p.items) ?? [];
    const all = [...base, ...chainTasks.filter(t => !base.some(row => row.id === t.id))];
    if (focus.data && !all.some(t => t.id === focus.data.id)) all.push(focus.data);
    return applyOverlays(all, pending).filter(t => !t.parentId && allowed.has(t.listId));
  }, [q.data, focus.data, lists, pending, chainTasks]);
  const byId = useMemo(() => new Map(items.map(t => [t.id, t])), [items]);
  const layout = useMemo(() => dependencyLayout(items), [items]);
  // 0.337.3: narrow – keeping chains together: after a task, its follow-up step follows directly as soon as all its prerequisites are met
  const mobileOrder = useMemo(() => {
    const pos = new Map(layout.sequence.map((id, i) => [id, i]));
    const succ = new Map<string, string[]>();
    for (const task of items) for (const d of task.dependsOn) if (byId.has(d)) succ.set(d, [...(succ.get(d) ?? []), task.id]);
    const placed = new Set<string>(), out: string[] = [];
    const visit = (id: string) => {
      if (placed.has(id) || !byId.has(id) || byId.get(id)!.dependsOn.some(d => byId.has(d) && !placed.has(d))) return;
      placed.add(id); out.push(id);
      for (const next of [...(succ.get(id) ?? [])].sort((x, y) => (pos.get(x) ?? 0) - (pos.get(y) ?? 0))) visit(next);
    };
    for (const id of layout.sequence) visit(id);
    for (const id of layout.sequence) if (!placed.has(id)) { placed.add(id); out.push(id); }
    return out;
  }, [layout, items, byId]);
  const targets = useMemo(() => connecting ? dependencyTargets(items, connecting) : new Map(), [items, connecting]);
  const selected = byId.get(picked) ?? items[0];
  const visiblePredecessors = selected?.dependsOn.filter(id => byId.has(id)).length ?? 0;
  const missingChain = (() => {
    if (!selected) return false;
    const seen = new Set<string>();
    const queue = [...selected.dependsOn];
    while (queue.length) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const task = byId.get(id);
      if (!task) return true;
      queue.push(...task.dependsOn);
    }
    return false;
  })();
  const loadPredecessorChain = async () => {
    if (!selected || chainLoading) return;
    setChainLoading(true);
    setChainIncomplete(false);
    const loaded = new Map(byId);
    const seen = new Set<string>();
    let pendingIds = [...selected.dependsOn];
    let incomplete = false;
    try {
      while (pendingIds.length) {
        const batch = [...new Set(pendingIds)].filter(id => !seen.has(id));
        pendingIds = [];
        if (!batch.length) break;
        for (const id of batch) seen.add(id);
        const results: (TaskDto | null)[] = [];
        for (let offset = 0; offset < batch.length; offset += 20) {
          results.push(...await Promise.all(batch.slice(offset, offset + 20).map(id => loaded.get(id) ?? api.get<TaskDto>(`/api/tasks/${id}`).catch(() => null))));
        }
        for (const task of results) {
          if (!task || task.projectId !== projectId || task.parentId || !lists.some(list => list.id === task.listId)) { incomplete = true; continue; }
          loaded.set(task.id, task);
          pendingIds.push(...task.dependsOn);
        }
      }
      setChainTasks([...loaded.values()].filter(task => !byId.has(task.id)));
      setChainIncomplete(incomplete);
      setCenterAfterLoad(selected.id);
    } finally { setChainLoading(false); }
  };
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const marker = useId().replace(/:/g, '');
  useEffect(() => {
    if (!stage.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(stage.current); return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!focusId || !byId.has(focusId)) return;
    stage.current?.querySelector<HTMLElement>(`[data-graph-task="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [focusId, focusId ? byId.has(focusId) : false, width]);
  useEffect(() => {
    if (!centerAfterLoad || !byId.has(centerAfterLoad)) return;
    const cards = stage.current?.querySelectorAll<HTMLElement>(`[data-graph-task="${CSS.escape(centerAfterLoad)}"]`);
    [...cards ?? []].find(card => card.getClientRects().length)?.scrollIntoView({ block: 'nearest', inline: 'center' });
    setCenterAfterLoad('');
  }, [centerAfterLoad, byId, width]);
  const canvasWidth = Math.max(width, layout.columns * 224 + (layout.columns - 1) * GAP + 48);
  const cardWidth = Math.min(320, (canvasWidth - 48 - (layout.columns - 1) * GAP) / layout.columns);
  const left = Math.max(0, (canvasWidth - layout.columns * cardWidth - (layout.columns - 1) * GAP) / 2);
  const positions = new Map(layout.nodes.map(n => [n.id, { x: left + n.column * (cardWidth + GAP), y: n.row * ROW + 24 }]));
  const connect = (from: string, to: string) => {
    if (!rights.edit || !byId.has(from) || !byId.has(to) || from.startsWith('tmp-') || to.startsWith('tmp-')) return;
    const issue = dependencyTargets(items, from).get(to);
    if (issue) { toast(t(`graph.invalid.${issue}`), { kind: 'error' }); return; }
    changeDependencies(byId.get(to)!, [from], []);
    setPicked(to); setConnecting(''); setReveal({ from, to });
  };
  useEffect(() => {
    if (!reveal || !byId.get(reveal.to)?.dependsOn.includes(reveal.from)) return;
    const from = positions.get(reveal.from), to = positions.get(reveal.to), scroller = stage.current;
    if (from && to && scroller) {
      const middle = (from.x + to.x + cardWidth) / 2;
      scroller.scrollTo({ left: Math.max(0, middle - scroller.clientWidth / 2), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      [...scroller.querySelectorAll<HTMLElement>(`[data-graph-task="${CSS.escape(reveal.to)}"]`)].find(element => element.getClientRects().length)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      setReveal(null);
    }
  }, [reveal, layout, width]);
  useEffect(() => {
    if (!connecting) return;
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { setConnecting(''); setDrag(null); } };
    window.addEventListener('keydown', cancel); return () => window.removeEventListener('keydown', cancel);
  }, [connecting]);
  const blockers = (task: TaskDto) => {
    const knownOpen = task.dependsOn.filter(id => byId.has(id) && !byId.get(id)!.completedAt).length;
    return task.dependsOn.every(id => byId.has(id)) ? knownOpen : Math.max(knownOpen, task.blockers);
  };
  const renderCard = (task: TaskDto, mode: 'desktop' | 'mobile') => <GraphConnector id={task.id} title={task.title} mode={mode} editable={rights.edit && !task.id.startsWith('tmp-')} connecting={connecting} issue={targets.get(task.id)} onStart={() => { setConnecting(old => old === task.id ? '' : task.id); }} onConnect={() => connect(connecting, task.id)}>
    <GraphCard task={task} projectKey={projectKey} selected={selected?.id === task.id} blockers={blockers(task)} connecting={mode === 'mobile' && rights.edit && !task.id.startsWith('tmp-') ? connecting === task.id : undefined} onConnect={() => setConnecting(old => old === task.id ? '' : task.id)} onSelect={() => connecting ? connect(connecting, task.id) : setPicked(task.id)} onAdd={rights.edit && !task.id.startsWith('tmp-') ? direction => { setPicked(task.id); setCreating({ id: task.id, direction }); } : undefined} />
  </GraphConnector>;
  useExportSource(() => ({ title: t('view.dependencies'), file: t('view.dependencies'), scope: [t('graph.direction'), t('graph.loaded', { n: items.length, total: q.data?.pages[0]?.total ?? items.length })], columns: [{ label: t('tools.tasks') }, { label: t('deps.waitsFor') }, { label: t('listSort.status') }], groups: [{ rows: items.map(task => [task.title, task.dependsOn.flatMap(id => byId.has(id) ? [byId.get(id)!.title] : []).join(' · '), task.completedAt ? t('graph.done') : blockers(task) ? t('graph.waitCount', { n: blockers(task) }) : t('graph.ready')]) }] }));
  return <section aria-label={t('view.dependencies')} className="space-y-4" data-dependency-view="">
    <ToolHeader title={t('graph.title')} primary={rights.edit && <Button onClick={() => setAdding(v => !v)} disabled={!selected || selected.id.startsWith('tmp-')} aria-expanded={adding}><Plus className="size-4" aria-hidden />{t('graph.add')}</Button>} />
    <p className="text-sm text-zinc-500">{t('graph.direction')}</p>
    {rights.edit && <><p className="hidden text-sm text-zinc-500 md:block">{t('graph.connectHint')}</p><p className="text-sm text-zinc-500 md:hidden">{t('graph.connectHintMobile')}</p></>}
    {q.isPending && <Loading>{t('common.loading')}</Loading>}
    {q.isError && <LoadError onRetry={() => void q.refetch()} />}
    {focus.isError && <Notice kind="error">{t('graph.focusMissing')}</Notice>}
    {!q.isPending && !q.isError && !items.length && <EmptyState><Workflow className="mx-auto mb-2 size-6" aria-hidden />{t('graph.empty')}</EmptyState>}
    {connecting && <div role="status" className="flex flex-wrap items-center gap-2 text-sm"><span>{t('graph.connecting', { title: byId.get(connecting)?.title ?? '' })}</span><Button variant="ghost" onClick={() => { setConnecting(''); setDrag(null); }}>{t('common.cancel')}</Button></div>}
    <DndContext sensors={sensors} autoScroll accessibility={{ screenReaderInstructions: { draggable: t('graph.connectHint') } }} collisionDetection={args => { const hits = pointerWithin(args); return hits.length ? hits : rectIntersection(args); }} onDragStart={event => { const id = event.active.data.current?.taskId; if (typeof id === 'string') { setConnecting(id); setDrag({ x: 0, y: 0 }); } }} onDragMove={event => setDrag(event.delta)} onDragCancel={() => { setConnecting(''); setDrag(null); }} onDragEnd={event => { const from = event.active.data.current?.taskId, to = event.over?.data.current?.taskId; setDrag(null); setConnecting(''); if (typeof from === 'string' && typeof to === 'string') connect(from, to); }}>
    <div ref={stage} className="max-w-full overflow-x-auto" data-graph-scroll="">
      <div className="relative hidden md:block" style={{ width: canvasWidth, height: layout.rows * ROW + 24 }}>
        <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden>
          <defs>{(['normal', 'active'] as const).map(kind => <marker key={kind} id={`${marker}-${kind}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 Z" className={kind === 'active' ? 'fill-[var(--color-accent)]' : 'fill-zinc-400 dark:fill-zinc-600'} /></marker>)}</defs>
          {layout.edges.map(e => {
            const from = positions.get(e.from)!, to = positions.get(e.to)!, active = e.from === selected?.id || e.to === selected?.id;
            const x1 = from.x + cardWidth, y1 = from.y + HEIGHT / 2, x2 = to.x - 6, y2 = to.y + HEIGHT / 2;
            const adjacent = to.x - from.x <= cardWidth + GAP + 1;
            const lane = Math.min(from.y, to.y) - 16;
            const d = adjacent ? `M ${x1} ${y1} C ${x1 + 28} ${y1}, ${x2 - 28} ${y2}, ${x2} ${y2}` : `M ${x1} ${y1} C ${x1 + 24} ${y1}, ${x1 + 24} ${lane}, ${x1 + 12} ${lane} L ${x2 - 18} ${lane} C ${x2 - 30} ${lane}, ${x2 - 30} ${y2}, ${x2} ${y2}`;
            return <path key={`${e.from}:${e.to}`} d={d} fill="none" strokeWidth={active ? 2 : 1.5} className={active ? 'stroke-[var(--color-accent)]' : 'stroke-zinc-400 dark:stroke-zinc-600'} markerEnd={`url(#${marker}-${active ? 'active' : 'normal'})`} />;
          })}
          {drag && positions.has(connecting) && (() => { const from = positions.get(connecting)!, x = from.x + cardWidth, y = from.y + HEIGHT / 2; return <path data-graph-preview="" d={`M ${x} ${y} L ${x + drag.x} ${y + drag.y}`} fill="none" strokeWidth="2" className="stroke-[var(--color-accent)]" markerEnd={`url(#${marker}-active)`} />; })()}
        </svg>
        {layout.nodes.map(n => <div key={n.id} className="motion-safe:transition-[left,top] motion-safe:duration-200" style={{ position: 'absolute', left: positions.get(n.id)!.x, top: positions.get(n.id)!.y, width: cardWidth, height: HEIGHT }}>{renderCard(byId.get(n.id)!, 'desktop')}</div>)}
      </div>
      {/* 0.337.3: narrow under each other – arrow between directly successive steps, otherwise “First:...” to tap */}
      <ol className="md:hidden" data-graph-mobile="">{mobileOrder.map((id, i) => {
        const task = byId.get(id)!, prev = i ? mobileOrder[i - 1] : undefined;
        const chained = !!prev && task.dependsOn.includes(prev);
        const others = task.dependsOn.filter(d => byId.has(d) && d !== (chained ? prev : ''));
        return <li key={id} data-graph-step={id}>
          {chained ? <div className="flex h-10 justify-center" aria-hidden data-graph-chain=""><span className="flex flex-col items-center text-zinc-400 dark:text-zinc-500"><span className="w-0.5 flex-1 rounded-full bg-current" /><ArrowDown className="-mt-2 size-5" strokeWidth={2.5} /></span></div> : i > 0 && <div className="h-5" />}
          {!!others.length && <div className="mb-1 flex flex-wrap items-center gap-1 text-xs text-zinc-500"><CornerDownRight className="size-3 shrink-0" aria-hidden />{t('graph.firstLabel')}{others.map(o => <button key={o} type="button" className="min-h-8 max-w-full truncate rounded-full border border-zinc-200 px-2 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800" onClick={() => { setPicked(o); stage.current?.querySelector<HTMLElement>(`[data-graph-step="${CSS.escape(o)}"]`)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); }}><span className="text-zinc-400">{taskKey(projectKey, byId.get(o)!.number)}</span> {byId.get(o)!.title}</button>)}</div>}
          {renderCard(task, 'mobile')}
        </li>;
      })}</ol>
    </div>
    </DndContext>
    {conflictQuery.data && <section className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-700" aria-label={t('graph.conflicts')}>
      <h3 className="font-medium">{t('graph.conflicts')} ({conflictQuery.data.items.length})</h3>
      {conflictQuery.data.items.length === 0 ? <p className="text-sm text-zinc-500">{t('graph.noConflicts')}</p> : <ul className="mt-2 max-h-64 space-y-2 overflow-auto text-sm">{conflictQuery.data.items.map((item, index) => <li key={`${item.taskId}:${item.predecessorId}:${index}`}><button type="button" className="text-left hover:underline" onClick={() => onOpen(item.taskId)}>{item.title}</button> ({item.startDate ?? item.dueDate}) ← <button type="button" className="text-left hover:underline" onClick={() => onOpen(item.predecessorId)}>{item.predecessorTitle}</button> ({item.predecessorDueDate})</li>)}</ul>}
    </section>}
    <Legend label={t('graph.legend')} items={[{ mark: <Circle className="size-3 text-green-700 dark:text-green-400" />, text: t('graph.ready') }, { mark: <Hourglass className="size-3 text-amber-700 dark:text-amber-400" />, text: t('graph.waiting') }, { mark: <Check className="size-3" />, text: t('graph.done') }]} />
    {q.data && <p className="text-xs text-zinc-500">{t('graph.loaded', { n: items.length, total: q.data.pages[0]?.total ?? items.length })}</p>}
    {q.hasNextPage && <Button busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('task.more')}</Button>}
    {selected && <div className="space-y-4 border-t border-zinc-200 pt-4 dark:border-zinc-800" data-graph-selected={selected.id}>
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><p className="text-xs text-zinc-500">{taskKey(projectKey, selected.number)}</p><h3 className="break-words font-semibold">{selected.title}</h3></div><div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => onOpen(selected.id)}>{t('graph.openTask')}</Button>{rights.execute && !selected.id.startsWith('tmp-') && <Button onClick={() => void setCompleted(selected, !selected.completedAt).catch(() => {})}>{selected.completedAt ? t('graph.reopen') : t('graph.complete')}</Button>}</div></div>
      <Dependencies task={selected} projectKey={projectKey} onOpenTask={id => byId.has(id) ? setPicked(id) : onOpen(id)} onRemoveSuccessor={async id => { try { const successor = await api.get<TaskDto>(`/api/tasks/${id}`); changeDependencies(successor, [], [selected.id]); } catch (e) { toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' }); } }} />
      {!!selected.dependsOn.length && <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500"><span>{t('graph.predecessorCount', { visible: visiblePredecessors, total: selected.dependsOn.length })}</span>{missingChain && <Button variant="ghost" busy={chainLoading} onClick={() => void loadPredecessorChain()}>{t('graph.loadChain')}</Button>}</div>}
      {chainIncomplete && <p className="text-xs text-zinc-500">{t('graph.chainIncomplete')}</p>}
      {adding && rights.edit && <DependencyEditor key={selected.id} projectId={projectId} target={selected} onCancel={() => setAdding(false)} />}
    </div>}
    {creating && byId.has(creating.id) && rights.edit && <NewDependencyTask key={`${creating.id}:${creating.direction}`} task={byId.get(creating.id)!} direction={creating.direction} members={members} onCancel={() => setCreating(null)} onCreated={task => { setCreating(null); setPicked(task.id); setReveal(creating.direction === 'after' ? { from: creating.id, to: task.id } : { from: task.id, to: creating.id }); onOpen(task.id); }} />}
  </section>;
}

function GraphCard({ task, projectKey, selected, blockers, onSelect, onAdd, connecting, onConnect }: { task: TaskDto; projectKey: string; selected: boolean; blockers: number; onSelect: () => void; onAdd?: (direction: 'before' | 'after') => void; connecting?: boolean; onConnect?: () => void }) {
  return <div className={`flex size-full min-h-32 flex-col rounded-xl border bg-white dark:bg-zinc-950 ${selected ? 'border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-700'}`}><button type="button" aria-pressed={selected} onClick={onSelect} className="flex min-h-0 flex-1 flex-col gap-2 rounded-xl p-3 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900">
    <span className="text-xs text-zinc-500">{taskKey(projectKey, task.number)}</span><span className={`line-clamp-3 break-words text-sm ${task.completedAt ? 'text-zinc-500 line-through' : 'font-medium'}`} title={task.title}>{task.title}</span>
    <span className={`mt-auto flex items-center gap-1 text-xs ${task.completedAt ? 'text-zinc-500' : blockers ? 'text-amber-700 dark:text-amber-400' : 'text-green-700 dark:text-green-400'}`}>{task.completedAt ? <Check className="size-3 shrink-0" aria-hidden /> : blockers ? <Hourglass className="size-3 shrink-0" aria-hidden /> : <Circle className="size-3 shrink-0" aria-hidden />}{task.completedAt ? t('graph.done') : blockers === 1 ? t('graph.waitOne') : blockers ? t('graph.waitCount', { n: blockers }) : t('graph.ready')}</span>
  </button>{onAdd && <div className="flex shrink-0 border-t border-zinc-100 dark:border-zinc-800"><button type="button" onClick={() => onAdd('before')} aria-label={t('graph.addBefore', { title: task.title })} className="flex min-h-11 flex-1 items-center justify-center gap-1 rounded-bl-xl text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"><Plus className="size-3" aria-hidden />{t('graph.before')}</button><button type="button" onClick={() => onAdd('after')} aria-label={t('graph.addAfter', { title: task.title })} className="flex min-h-11 flex-1 items-center justify-center gap-1 rounded-br-xl text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"><Plus className="size-3" aria-hidden />{t('graph.after')}</button>{connecting !== undefined && <button type="button" onClick={onConnect} aria-pressed={connecting} aria-label={t('graph.connectFrom', { title: task.title })} className="flex min-h-11 flex-1 items-center justify-center gap-1 border-l border-zinc-100 text-xs hover:bg-zinc-100 aria-pressed:bg-[var(--color-accent)] aria-pressed:text-white dark:border-zinc-800 dark:hover:bg-zinc-800" data-graph-mobile-connect=""><ArrowDown className="size-3" aria-hidden />{t('graph.connectShort')}</button>}</div>}</div>;
}

function DependencyEditor({ projectId, target, onCancel }: { projectId: string; target: TaskDto; onCancel: () => void }) {
  const [source, setSource] = useState<{ id: string; title: string }[]>([]);
  return <div className="space-y-3 rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900" data-dependency-editor=""><p className="text-sm font-medium">{t('graph.predecessorFor', { title: target.title })}</p><TaskPicker projectId={projectId} selected={source} onChange={tasks => setSource(tasks.slice(-1))} exclude={[target.id, ...target.dependsOn]} /><div className="flex gap-2"><Button variant="primary" disabled={!source.length} onClick={() => { if (source[0]) changeDependencies(target, [source[0].id], []); onCancel(); }}>{t('graph.connect')}</Button><Button onClick={onCancel}>{t('common.cancel')}</Button></div></div>;
}
