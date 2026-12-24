import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CalendarDays, Package, Pencil, Plus, Route, Users } from 'lucide-react';
import type { EditableProjectPlanDto, PlanLibraryModuleDto, PlanModule, PlanStep, ProjectMemberDto } from '@werft/contracts';
import type { ProjectTool } from '@werft/domain';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import { LoadError, Loading } from '../../ui/Skeleton.js';
import { useOpen } from '../project/Linked.js';
import { AnchorRow } from './PlanAnchorRow.js';
import { RoleOptions, useTeamNames } from './roleOptions.js';
import { ApplyModuleEditor, BindingEditor, CaptureEditor, ModuleEditor, NameEditor, StepEditor } from './PlanEditors.js';
import { planWrite } from './planActions.js';

type Editor = { kind: 'role' | 'anchor'; item?: { key: string; name: string; archived?: boolean } } | { kind: 'step'; item?: PlanStep } | { kind: 'capture' } | { kind: 'module' | 'apply' | 'publish'; item: PlanModule } | { kind: 'binding'; roleKey?: string; anchorKey?: string } | { kind: 'library' };

/** Optional project setup works for both empty and template-derived projects. */
export function PlanDialog({ projectId, workspaceId, members, onClose }: { projectId: string; workspaceId?: string; members: ProjectMemberDto[]; onClose: () => void }) {
  const q = useQuery({ queryKey: ['p', projectId, 'planManage'], queryFn: () => api.get<EditableProjectPlanDto>(`/api/projects/${projectId}/plan/manage`), refetchInterval: 5000 });
  const teams = useTeamNames(workspaceId);
  const [editor, setEditor] = useState<Editor | null>(null), [archived, setArchived] = useState(false), [busy, setBusy] = useState(false);
  const open = useOpen(projectId);
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['p', projectId] }), queryClient.invalidateQueries({ queryKey: ['ws', workspaceId, 'plan-modules'] })]);
  const done = () => {
    // Load the new version before another editor can capture its conflict base.
    void queryClient.invalidateQueries({ queryKey: ['p', projectId] }).then(() => setEditor(null));
    void queryClient.invalidateQueries({ queryKey: ['ws', workspaceId, 'plan-modules'] });
  };
  const run = (promise: Promise<unknown>) => { setBusy(true); void promise.then(async () => { await refresh(); setBusy(false); }, e => { setBusy(false); toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' }); }); };
  const data = q.data, plan = data?.plan;
  const write = (body: object) => planWrite(projectId, `/api/projects/${projectId}/plan/manage`, { ...body, expectedVersion: plan!.version });
  const context = data ? { projectId, data, onDone: done } : null;
  return <Sheet open onClose={onClose} title={t('plan.title')} wide>
    {!data || !plan || !context ? q.isError ? <LoadError onRetry={() => void q.refetch()} /> : <Loading><div className="min-h-64" /></Loading> : editor ? <div className="space-y-4" data-plan-editor={editor.kind}>
      {(editor.kind === 'role' || editor.kind === 'anchor') && <NameEditor {...context} kind={editor.kind} item={editor.item} />}
      {editor.kind === 'step' && <StepEditor {...context} item={editor.item} />}
      {editor.kind === 'capture' && <CaptureEditor {...context} />}
      {editor.kind === 'binding' && <BindingEditor {...context} roleKey={editor.roleKey} anchorKey={editor.anchorKey} />}
      {editor.kind === 'module' && <ModuleEditor {...context} item={editor.item} />}
      {(editor.kind === 'apply' || editor.kind === 'publish') && <ApplyModuleEditor {...context} item={editor.item} publish={editor.kind === 'publish'} />}
      {editor.kind === 'library' && <Library {...context} workspaceId={workspaceId!} />}
    </div> : <div className="space-y-6" data-plan-dialog="">
      <p className="text-sm text-zinc-500">{t('pmgr.intro')}</p>
      <div className="flex flex-wrap gap-2"><Button onClick={() => setEditor({ kind: 'anchor' })}><CalendarDays className="size-4" aria-hidden />{t('pmgr.addAnchor')}</Button><Button onClick={() => setEditor({ kind: 'role' })}><Users className="size-4" aria-hidden />{t('pmgr.addRole')}</Button><Button onClick={() => setEditor({ kind: 'step' })}><Route className="size-4" aria-hidden />{t('pmgr.addStep')}</Button><Button onClick={() => setEditor({ kind: 'capture' })}><Package className="size-4" aria-hidden />{t('pmgr.addModule')}</Button></div>
      {plan.blueprint && <p className="text-xs text-zinc-500">{t('plan.from', { name: plan.blueprint.name, v: plan.blueprint.contentVersion })}</p>}
      {plan.blueprint && plan.blueprint.latestVersion > plan.blueprint.contentVersion && <Notice>{t('plan.newer', { v: plan.blueprint.latestVersion })} {plan.blueprint.changes}</Notice>}
      {plan.missingTools.length > 0 && <div className="space-y-2" data-missing-tools=""><Notice>{t('plan.missingTools', { tools: plan.missingTools.map(tool => t(`tools.${tool as ProjectTool}`)).join(', ') })}</Notice><Button disabled={busy} onClick={() => run(planWrite(projectId, `/api/projects/${projectId}/plan/tools`, {}))}>{t('plan.repairTools')}</Button></div>}
      {plan.anchors.filter(a => archived || !a.archived).length > 0 && <section aria-label={t('bp.anchors')} className="space-y-3"><h3 className="flex items-center gap-2 font-semibold"><CalendarDays className="size-4" />{t('bp.anchors')}</h3>
        {plan.anchors.filter(a => archived || !a.archived).map(a => <div key={a.key} className="space-y-2"><AnchorRow projectId={projectId} anchor={a} version={plan.version} onDone={refresh} onFail={e => toast(e instanceof Error ? e.message : t('error.generic'), { kind: 'error' })} /><div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setEditor({ kind: 'anchor', item: a })}><Pencil className="size-4" />{t('pmgr.rename')}</Button>{!a.archived && <Button variant="ghost" onClick={() => setEditor({ kind: 'binding', anchorKey: a.key })}>{t('pmgr.linkTasks')}</Button>}<Button variant="ghost" disabled={busy} onClick={() => run(write({ action: 'anchor', key: a.key, name: a.name, archived: !a.archived }))}>{t(a.archived ? 'pmgr.restore' : 'pmgr.archive')}</Button>{a.archived && <span className="self-center text-xs text-zinc-500">{t('pmgr.archived')}</span>}</div></div>)}
      </section>}
      {plan.roles.filter(r => archived || !r.archived).length > 0 && <section aria-label={t('bp.roles')} className="space-y-3"><h3 className="flex items-center gap-2 font-semibold"><Users className="size-4" />{t('bp.roles')}</h3><p className="text-sm text-zinc-500">{t('plan.rolesHint')}</p>
        {plan.roles.filter(r => archived || !r.archived).map(r => <div key={r.key} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-plan-role={r.key}><label className="flex flex-wrap items-center gap-2 text-sm"><span className="min-w-40 font-medium">{r.name}</span><Select disabled={busy || r.archived} value={r.userId ?? (r.teamId ? `team:${r.teamId}` : '')} aria-label={t('bp.roleOf', { name: r.name })} onChange={e => { const v = e.target.value; run(planWrite(projectId, `/api/projects/${projectId}/roles/${r.key}`, { expectedVersion: plan.version, userId: v.startsWith('team:') ? null : v || null, teamId: v.startsWith('team:') ? v.slice(5) : null }, 'PUT')); }}><option value="">{t('bp.roleOpen')}</option><RoleOptions people={members.filter(m => m.role !== 'guest').map(m => ({ id: m.userId, name: m.name }))} teams={teams.data?.items ?? []} /></Select></label><div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setEditor({ kind: 'role', item: r })}><Pencil className="size-4" />{t('pmgr.rename')}</Button>{!r.archived && <Button variant="ghost" onClick={() => setEditor({ kind: 'binding', roleKey: r.key })}>{t('pmgr.linkTasks')}</Button>}<Button variant="ghost" disabled={busy} onClick={() => run(write({ action: 'role', key: r.key, name: r.name, archived: !r.archived }))}>{t(r.archived ? 'pmgr.restore' : 'pmgr.archive')}</Button>{r.archived && <span className="self-center text-xs text-zinc-500">{t('pmgr.archived')}</span>}</div></div>)}
      </section>}
      {data.steps.length > 0 && <section aria-label={t('pmgr.workpathTitle')} className="space-y-3" data-workpath=""><h3 className="flex items-center gap-2 font-semibold"><Route className="size-4" />{t('pmgr.workpathTitle')}</h3><p className="text-sm text-zinc-500">{t('pmgr.workpathHint')}</p><ol className="space-y-3">
        {data.steps.map((step, i) => <li key={step.key} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-workpath-step={i + 1}><p className="font-medium">{i + 1}. {step.title}</p><p className="text-xs text-zinc-500">{t(`tools.${step.tool}`)}{step.roleKey && plan.roles.find(r => r.key === step.roleKey) ? ` · ${plan.roles.find(r => r.key === step.roleKey)!.name}` : ''}</p><p className="text-sm">{t('bp.workpathCreates', { text: step.creates })}</p>{step.separate && <p className="text-sm text-zinc-500">{t('bp.workpathSeparate', { text: step.separate })}</p>}{step.manual && <p className="text-sm text-amber-700 dark:text-amber-300" data-workpath-manual="">{t('bp.workpathManual')}</p>}{step.refs.length > 0 && <div className="flex flex-wrap gap-2">{step.refs.map(ref => <Button variant="ghost" key={ref.kind + ref.id} onClick={() => open(ref)}>{t(`pmgr.open.${ref.kind}`)}</Button>)}</div>}<div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setEditor({ kind: 'step', item: step })}><Pencil className="size-4" />{t('pmgr.edit')}</Button><Button variant="ghost" disabled={busy || i === 0} aria-label={t('pmgr.moveUp', { name: step.title })} onClick={() => { const keys = data.steps.map(s => s.key); [keys[i - 1], keys[i]] = [keys[i]!, keys[i - 1]!]; run(write({ action: 'steps.order', keys })); }}><ArrowUp className="size-4" /></Button><Button variant="ghost" disabled={busy || i === data.steps.length - 1} aria-label={t('pmgr.moveDown', { name: step.title })} onClick={() => { const keys = data.steps.map(s => s.key); [keys[i], keys[i + 1]] = [keys[i + 1]!, keys[i]!]; run(write({ action: 'steps.order', keys })); }}><ArrowDown className="size-4" /></Button><Button variant="ghost" disabled={busy} onClick={() => run(write({ action: 'step.remove', key: step.key }))}>{t('pmgr.removeStep')}</Button></div></li>)}
      </ol></section>}
      <section aria-label={t('bp.modules')} className="space-y-3"><div className="flex flex-wrap items-center gap-2"><h3 className="flex-1 font-semibold">{t('bp.modules')}</h3>{workspaceId && <Button onClick={() => setEditor({ kind: 'library' })}>{t('pmgr.fromWorkspace')}</Button>}</div>
        {data.modules.filter(m => archived || !m.archived).map(m => <div key={m.key} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-module={m.key}><div className="flex flex-wrap items-start gap-2"><div className="min-w-0 flex-1"><p className="font-medium">{m.content.name}</p><p className="text-sm text-zinc-500">{m.content.summary}</p></div>{m.installed && <span className="text-xs text-zinc-500" data-module-runs={m.runs ?? 1}>{m.content.repeatable ? t('plan.runs', { n: m.runs ?? 1 }) : t('plan.installed')}</span>}{(!m.installed || m.content.repeatable) && !m.archived && <Button disabled={busy} onClick={() => setEditor({ kind: 'apply', item: m })} data-module-add={m.key}>{t(m.installed ? 'plan.addAgain' : 'plan.addModule')}</Button>}</div><div className="flex flex-wrap gap-2"><Button variant="ghost" onClick={() => setEditor({ kind: 'module', item: m })}><Pencil className="size-4" />{t('pmgr.edit')}</Button>{!m.archived && <Button variant="ghost" onClick={() => setEditor({ kind: 'publish', item: m })}>{t('pmgr.publish')}</Button>}{data.published?.[m.key] && <Button variant="ghost" disabled={busy} onClick={() => run(planWrite(projectId, `/api/projects/${projectId}/plan/modules/${m.key}/withdraw`, { expectedVersion: plan.version, confirmed: true }))}>{t('pmgr.withdraw')}</Button>}<Button variant="ghost" disabled={busy} onClick={() => run(write({ action: 'module.save', key: m.key, content: m.content, archived: !m.archived }))}>{t(m.archived ? 'pmgr.restore' : 'pmgr.archive')}</Button></div>{m.archived && <p className="text-xs text-zinc-500">{t('pmgr.archived')}</p>}</div>)}
      </section>
      {(plan.roles.some(r => r.archived) || plan.anchors.some(a => a.archived) || data.modules.some(m => m.archived)) && <label className="flex min-h-11 items-center gap-2 text-sm"><input className="size-5" type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />{t('pmgr.showArchived')}</label>}
      {busy && <Notice>{t('pmgr.saving')}</Notice>}
    </div>}
  </Sheet>;
}

function Library({ projectId, workspaceId, data, onDone }: { projectId: string; workspaceId: string; data: EditableProjectPlanDto; onDone: () => void }) {
  const q = useQuery({ queryKey: ['ws', workspaceId, 'plan-modules'], queryFn: () => api.get<{ items: PlanLibraryModuleDto[] }>(`/api/workspaces/${workspaceId}/plan-modules`) });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <div className="space-y-4"><h3 className="text-lg font-semibold">{t('pmgr.fromWorkspace')}</h3><p className="text-sm text-zinc-500">{t('pmgr.libraryHint')}</p>{q.isPending && <p>{t('common.loading')}</p>}{q.data?.items.length === 0 && <Notice>{t('pmgr.libraryEmpty')}</Notice>}{(q.isError || error) && <Notice kind="error">{error || t('error.generic')}</Notice>}{q.data?.items.map(m => <div key={m.id} className="space-y-2 rounded-xl border p-3"><p className="font-medium">{m.name} · {t('pmgr.revision', { n: m.version })}</p><p className="text-sm">{m.summary}</p><Button disabled={busy || data.modules.some(x => x.source?.libraryId === m.libraryId && x.source.version === m.version)} onClick={() => { setBusy(true); void planWrite(projectId, `/api/projects/${projectId}/plan/manage`, { action: 'module.import', releaseId: m.id, expectedVersion: data.plan.version }).then(onDone, e => { setError(e instanceof Error ? e.message : t('error.generic')); setBusy(false); }); }}><Plus className="size-4" />{t('pmgr.import')}</Button></div>)}<Button disabled={busy} onClick={onDone}>{t('common.back')}</Button></div>;
}
