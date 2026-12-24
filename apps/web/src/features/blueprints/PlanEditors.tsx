import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { EditableProjectPlanDto, PlanBindingPreviewDto, PlanChoice, PlanModule, PlanStep } from '@werft/contracts';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { drafts } from '../../platform/drafts.js';
import { formatDue, t } from '../../i18n/index.js';
import { Button, Input, Select, Notice, Field } from '../../ui/ui.js';
import { PlanChoicePicker } from './PlanChoicePicker.js';
import { PROJECT_TOOLS } from '@werft/domain';
import { planWrite } from './planActions.js';

const newKey = (prefix: string) => `${prefix}-${newUuid().replaceAll('-', '')}`;
export { newKey as newPlanKey };
type Context = { projectId: string; data: EditableProjectPlanDto; onDone: () => void };
type Draft<T> = { value: T; baseVersion: number; pending?: string };
function useForm<T extends object>(key: string, initial: T, version: number) {
  const initialDraft = useRef(drafts.get<Draft<T>>(key));
  const [value, setValue] = useState(initialDraft.current?.value ?? initial);
  const [baseVersion, setBaseVersion] = useState(initialDraft.current?.baseVersion ?? version);
  const change = (next: T) => { setValue(next); drafts.set(key, { value: next, baseVersion }); };
  const stale = version !== baseVersion;
  const conflict = stale ? <Notice><p>{t('pmgr.changedElsewhere')}</p><Button onClick={() => { setBaseVersion(version); drafts.set(key, { value, baseVersion: version }); }}>{t('pmgr.keepDraftLatest')}</Button></Notice> : null;
  return { value, change, key, version: baseVersion, stale, conflict };
}
function Commit({ run, onDone, children, label = t('common.save'), disabled = false }: { run: () => Promise<unknown>; onDone: () => void; children?: ReactNode; label?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return <div className="space-y-3"><fieldset disabled={busy} className="min-w-0 space-y-3">{children}</fieldset>{error && <Notice kind="error">{error}</Notice>}{busy && <Notice>{t('pmgr.saving')}</Notice>}<div className="flex flex-wrap gap-2"><Button variant="primary" busy={busy} disabled={disabled} onClick={() => { setBusy(true); setError(''); void run().then(() => { if (mounted.current) onDone(); }, e => { if (mounted.current) { setError(e instanceof Error ? e.message : t('error.generic')); setBusy(false); } }); }}>{label}</Button><Button disabled={busy} onClick={onDone}>{t('pmgr.backDraft')}</Button></div></div>;
}
const textarea = 'min-h-28 w-full rounded-lg border border-zinc-300 p-3 text-sm dark:border-zinc-700 dark:bg-zinc-900';

export function NameEditor({ projectId, data, onDone, kind, item }: Context & { kind: 'role' | 'anchor'; item?: { key: string; name: string; archived?: boolean } }) {
  const form = useForm(`plan:${projectId}:${kind}:${item?.key ?? 'new'}`, { key: item?.key ?? newKey(kind === 'role' ? 'r' : 'a'), name: item?.name ?? '' }, data.plan.version);
  return <Commit onDone={onDone} disabled={form.stale} run={() => { if (!form.value.name.trim()) return Promise.reject(Error(t('pmgr.nameRequired'))); return planWrite(projectId, `/api/projects/${projectId}/plan/manage`, { action: kind, ...form.value, expectedVersion: form.version }, 'POST', form.key); }}>
    {form.conflict}<h3 className="text-lg font-semibold">{t(kind === 'role' ? 'pmgr.roleTitle' : 'pmgr.anchorTitle')}</h3>
    <Field label={t('pmgr.name')}><Input value={form.value.name} onChange={e => form.change({ ...form.value, name: e.target.value })} maxLength={60} autoFocus /></Field>
    <p className="text-sm text-zinc-500">{t(kind === 'role' ? 'pmgr.roleHint' : 'pmgr.anchorHint')}</p>
  </Commit>;
}

export function StepEditor({ projectId, data, onDone, item }: Context & { item?: PlanStep }) {
  const form = useForm<PlanStep>(`plan:${projectId}:step:${item?.key ?? 'new'}`, item ?? { key: newKey('w'), title: '', tool: 'tasks', creates: '', refs: [] }, data.plan.version);
  const value = form.value;
  return <Commit onDone={onDone} disabled={form.stale} run={() => { if (!value.title.trim()) return Promise.reject(Error(t('pmgr.nameRequired'))); return planWrite(projectId, `/api/projects/${projectId}/plan/manage`, { action: 'step', step: value, expectedVersion: form.version }, 'POST', form.key); }}>
    {form.conflict}<h3 className="text-lg font-semibold">{t('pmgr.stepTitle')}</h3>
    <Field label={t('pmgr.name')}><Input value={value.title} onChange={e => form.change({ ...value, title: e.target.value })} maxLength={80} autoFocus /></Field>
    <Field label={t('pmgr.result')}><textarea className={textarea} value={value.creates} onChange={e => form.change({ ...value, creates: e.target.value })} maxLength={1000} /></Field>
    <div className="flex flex-wrap gap-3"><Field label={t('pmgr.tool')}><Select value={value.tool} onChange={e => form.change({ ...value, tool: e.target.value as PlanStep['tool'] })}>{(['tasks', ...PROJECT_TOOLS] as const).map(tool => <option key={tool} value={tool}>{t(`tools.${tool}`)}</option>)}</Select></Field><Field label={t('pmgr.roleTitle')}><Select value={value.roleKey ?? ''} onChange={e => form.change({ ...value, roleKey: e.target.value || null })}><option value="">{t('pmgr.none')}</option>{data.plan.roles.filter(r => !r.archived).map(r => <option key={r.key} value={r.key}>{r.name}</option>)}</Select></Field></div>
    <Field label={t('pmgr.separate')}><Input value={value.separate ?? ''} onChange={e => form.change({ ...value, separate: e.target.value })} maxLength={500} /></Field>
    <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!!value.manual} onChange={e => form.change({ ...value, manual: e.target.checked })} className="size-5" />{t('pmgr.manual')}</label>
    <details className="rounded-lg border p-3"><summary className="min-h-11 cursor-pointer font-medium">{t('pmgr.linkContents')}</summary><PlanChoicePicker projectId={projectId} kinds={['task', 'page', 'folder', 'event']} selected={value.refs} onChange={items => form.change({ ...value, refs: items.map(({ kind, id }) => ({ kind, id })) })} /></details>
    <p className="text-sm text-zinc-500">{t('pmgr.workpathHint')}</p>
  </Commit>;
}

export function CaptureEditor({ projectId, data, onDone }: Context) {
  const form = useForm(`plan:${projectId}:capture`, { key: newKey('m'), name: '', summary: '', items: [] as PlanChoice[] }, data.plan.version);
  const v = form.value;
  return <Commit onDone={onDone} disabled={form.stale} run={() => { if (!v.name.trim()) return Promise.reject(Error(t('pmgr.nameRequired'))); return planWrite(projectId, `/api/projects/${projectId}/plan/manage`, { action: 'module.capture', key: v.key, name: v.name, summary: v.summary, taskIds: v.items.filter(x => x.kind === 'task').map(x => x.id), pageIds: v.items.filter(x => x.kind === 'page').map(x => x.id), folderIds: v.items.filter(x => x.kind === 'folder').map(x => x.id), expectedVersion: form.version }, 'POST', form.key); }}>
    {form.conflict}<h3 className="text-lg font-semibold">{t('pmgr.captureTitle')}</h3>
    <Field label={t('pmgr.name')}><Input value={v.name} onChange={e => form.change({ ...v, name: e.target.value })} maxLength={80} autoFocus /></Field>
    <Field label={t('pmgr.description')}><textarea className={textarea} value={v.summary} onChange={e => form.change({ ...v, summary: e.target.value })} maxLength={300} /></Field>
    <p className="text-sm text-zinc-500">{t('pmgr.captureHint')}</p>
    <PlanChoicePicker projectId={projectId} kinds={['task', 'page', 'folder']} selected={v.items} onChange={items => form.change({ ...v, items })} />
    <Notice>{t('pmgr.captureSafety')}</Notice>
  </Commit>;
}

export function BindingEditor({ projectId, data, onDone, roleKey, anchorKey }: Context & { roleKey?: string; anchorKey?: string }) {
  type Rule = { anchor: string; offset: number; unit: 'days' | 'workdays' };
  const [task, setTask] = useState<PlanChoice | null>(null);
  const [role, setRole] = useState(roleKey ?? '');
  const [due, setDue] = useState<Rule | null>(anchorKey ? { anchor: anchorKey, offset: 0, unit: 'days' } : null), [start, setStart] = useState<Rule | null>(null);
  const base = useRef(data.plan.version);
  const [preview, setPreview] = useState<PlanBindingPreviewDto | null>(null), [previewError, setPreviewError] = useState('');
  useEffect(() => { setPreview(null); }, [task, role, due, start]);
  const anchors = data.plan.anchors.filter(a => !a.archived);
  const ruleEditor = (label: string, value: Rule | null, change: (v: Rule | null) => void) => <Field label={label}><div className="flex flex-wrap gap-2"><Select value={value?.anchor ?? ''} onChange={e => change(e.target.value ? { anchor: e.target.value, offset: value?.offset ?? 0, unit: value?.unit ?? 'days' } : null)}><option value="">{t('pmgr.keepDate')}</option>{anchors.map(a => <option key={a.key} value={a.key}>{a.name}</option>)}</Select>{value && <><Input aria-label={t('pmgr.offset')} type="number" min={-730} max={730} value={value.offset} className="max-w-28" onChange={e => change({ ...value, offset: Number(e.target.value) })} /><Select aria-label={t('pmgr.unit')} value={value.unit} onChange={e => change({ ...value, unit: e.target.value as Rule['unit'] })}><option value="days">{t('pmgr.days')}</option><option value="workdays">{t('pmgr.workdays')}</option></Select></>}</div></Field>;
  return <Commit onDone={onDone} label={t('pmgr.applyBinding')} disabled={!preview} run={() => { if (!task || !task.version) return Promise.reject(Error(t('pmgr.chooseTask'))); return planWrite(projectId, `/api/projects/${projectId}/plan/bindings`, { expectedVersion: base.current, taskId: task.id, taskVersion: task.version, roleKey: role || null, due, start }, 'PUT'); }}>
    <h3 className="text-lg font-semibold">{t('pmgr.bindingTitle')}</h3>
    <PlanChoicePicker projectId={projectId} kinds={['task']} selected={task ? [task] : []} single onChange={items => { const next = items[0] ?? null; setTask(next); if (next) { setRole(roleKey ?? next.roleKey ?? ''); setDue(anchorKey ? { anchor: anchorKey, offset: 0, unit: 'days' } : next.anchorRule?.due ?? null); setStart(next.anchorRule?.start ?? null); } }} />
    <Field label={t('pmgr.roleTitle')}><Select value={role} onChange={e => setRole(e.target.value)}><option value="">{t('pmgr.none')}</option>{data.plan.roles.filter(r => !r.archived).map(r => <option key={r.key} value={r.key}>{r.name}</option>)}</Select></Field>
    {ruleEditor(t('pmgr.start'), start, setStart)}{ruleEditor(t('pmgr.due'), due, setDue)}
    <Notice>{t('pmgr.bindingHint')}</Notice>
    <Button disabled={!task?.version} onClick={() => { setPreviewError(''); void api.post<PlanBindingPreviewDto>(`/api/projects/${projectId}/plan/bindings/preview`, { opId: newOpId(), expectedVersion: base.current, taskId: task!.id, taskVersion: task!.version, roleKey: role || null, due, start }).then(setPreview, e => setPreviewError(e instanceof Error ? e.message : t('error.generic'))); }}>{t('plan.preview')}</Button>
    {previewError && <Notice kind="error">{previewError}</Notice>}
    {preview && <Notice><p className="font-medium">{preview.title}</p><p>{t('pmgr.start')}: {preview.fromStart ? formatDue(preview.fromStart) : '–'} → {preview.toStart ? formatDue(preview.toStart) : '–'}</p><p>{t('pmgr.due')}: {preview.fromDue ? formatDue(preview.fromDue) : '–'} → {preview.toDue ? formatDue(preview.toDue) : '–'}</p></Notice>}
  </Commit>;
}

export function ModuleEditor({ projectId, data, onDone, item }: Context & { item: PlanModule }) {
  const form = useForm(`plan:${projectId}:module:${item.key}`, item.content, data.plan.version);
  const v = form.value;
  const roles = [...item.roles, ...data.plan.roles.filter(r => !r.archived && !item.roles.some(x => x.key === r.key))];
  const anchors = [...item.anchors, ...data.plan.anchors.filter(a => !a.archived && !item.anchors.some(x => x.key === a.key))];
  const taskRule = (i: number, field: 'due' | 'start') => {
    const rule = v.tasks[i]![field];
    const change = (next: typeof rule) => form.change({ ...v, tasks: v.tasks.map((t, n) => n === i ? { ...t, [field]: next } : t) });
    return <Field label={t(field === 'due' ? 'pmgr.due' : 'pmgr.start')}><div className="flex flex-wrap gap-2"><Select value={rule?.anchor ?? ''} onChange={e => change(e.target.value ? { anchor: e.target.value, offset: rule?.offset ?? 0, unit: rule?.unit ?? 'days' } : undefined)}><option value="">{t('pmgr.none')}</option>{anchors.map(a => <option key={a.key} value={a.key}>{a.name}</option>)}</Select>{rule && <><Input aria-label={t('pmgr.offset')} type="number" className="max-w-28" min={-730} max={730} value={rule.offset} onChange={e => change({ ...rule, offset: Number(e.target.value) })} /><Select aria-label={t('pmgr.unit')} value={rule.unit} onChange={e => change({ ...rule, unit: e.target.value as 'days' | 'workdays' })}><option value="days">{t('pmgr.days')}</option><option value="workdays">{t('pmgr.workdays')}</option></Select></>}</div></Field>;
  };
  return <Commit onDone={onDone} disabled={form.stale} run={() => planWrite(projectId, `/api/projects/${projectId}/plan/manage`, { action: 'module.save', key: item.key, content: v, expectedVersion: form.version }, 'POST', form.key)}>
    {form.conflict}<h3 className="text-lg font-semibold">{t('pmgr.editModule')}</h3>
    <Field label={t('pmgr.name')}><Input value={v.name} maxLength={80} onChange={e => form.change({ ...v, name: e.target.value })} /></Field>
    <Field label={t('pmgr.description')}><textarea className={textarea} value={v.summary} maxLength={300} onChange={e => form.change({ ...v, summary: e.target.value })} /></Field>
    <Notice>{t('pmgr.definitionHint')}</Notice>
    <section className="space-y-3"><h4 className="font-semibold">{t('tools.tasks')}</h4>{v.tasks.map((task, i) => <details className="rounded-lg border p-3" key={task.key}><summary className="min-h-11 cursor-pointer break-words">{task.title || t('pmgr.newTask')}</summary><div className="space-y-3"><Field label={t('pmgr.name')}><Input value={task.title} maxLength={200} onChange={e => form.change({ ...v, tasks: v.tasks.map((t, n) => n === i ? { ...t, title: e.target.value } : t) })} /></Field><Field label={t('pmgr.description')}><textarea className={textarea} value={task.description ?? ''} maxLength={4000} onChange={e => form.change({ ...v, tasks: v.tasks.map((t, n) => n === i ? { ...t, description: e.target.value } : t) })} /></Field><Field label={t('pmgr.checklist')}><textarea className={textarea} value={task.checklist?.join('\n') ?? ''} onChange={e => form.change({ ...v, tasks: v.tasks.map((t, n) => n === i ? { ...t, checklist: e.target.value.split('\n').filter(Boolean) } : t) })} /></Field><Field label={t('pmgr.roleTitle')}><Select value={task.role ?? ''} onChange={e => form.change({ ...v, tasks: v.tasks.map((t, n) => n === i ? { ...t, role: e.target.value || undefined } : t) })}><option value="">{t('pmgr.none')}</option>{roles.map(r => <option key={r.key} value={r.key}>{r.name}</option>)}</Select></Field>{taskRule(i, 'start')}{taskRule(i, 'due')}<Button variant="danger" onClick={() => form.change({ ...v, tasks: v.tasks.filter((_, n) => n !== i).map(t => ({ ...t, dependsOn: t.dependsOn?.filter(k => k !== task.key) })) })}>{t('pmgr.remove')}</Button></div></details>)}<Button onClick={() => form.change({ ...v, tasks: [...v.tasks, { key: newKey('t'), title: t('pmgr.newTask'), ...(v.lists[0] ? { list: v.lists[0].key } : {}) }] })}>{t('pmgr.addTask')}</Button></section>
    <section className="space-y-3"><h4 className="font-semibold">{t('tools.docs')}</h4>{v.pages.map((page, i) => <details className="rounded-lg border p-3" key={page.key}><summary className="min-h-11 cursor-pointer break-words">{page.title}</summary><div className="space-y-3"><Field label={t('pmgr.name')}><Input value={page.title} maxLength={200} onChange={e => form.change({ ...v, pages: v.pages.map((p, n) => n === i ? { ...p, title: e.target.value } : p) })} /></Field><Field label={t('pmgr.noteContent')}><textarea className={textarea} value={page.body} maxLength={8000} onChange={e => form.change({ ...v, pages: v.pages.map((p, n) => n === i ? { ...p, body: e.target.value } : p) })} /></Field><Button variant="danger" onClick={() => form.change({ ...v, pages: v.pages.filter((_, n) => n !== i) })}>{t('pmgr.remove')}</Button></div></details>)}<Button onClick={() => form.change({ ...v, tools: [...new Set([...v.tools, 'docs' as const])], pages: [...v.pages, { key: newKey('p'), title: t('pmgr.newNote'), body: '', format: 'markdown' as const }] })}>{t('pmgr.addNote')}</Button></section>
    <section className="space-y-2"><h4 className="font-semibold">{t('pmgr.folders')}</h4>{v.folders.map((folder, i) => <div key={folder.key} className="flex gap-2"><Input aria-label={t('pmgr.folderName')} value={folder.name} maxLength={80} onChange={e => form.change({ ...v, folders: v.folders.map((f, n) => n === i ? { ...f, name: e.target.value } : f) })} /><Button variant="danger" onClick={() => form.change({ ...v, folders: v.folders.filter((_, n) => n !== i) })}>{t('pmgr.remove')}</Button></div>)}<Button onClick={() => form.change({ ...v, tools: [...new Set([...v.tools, 'files' as const])], folders: [...v.folders, { key: newKey('f'), name: t('pmgr.newFolder') }] })}>{t('pmgr.addFolder')}</Button></section>
  </Commit>;
}

export function ApplyModuleEditor({ projectId, data, onDone, item, publish = false }: Context & { item: PlanModule; publish?: boolean }) {
  const base = useRef(data.plan.version);
  const [roles, setRoles] = useState<Record<string, string>>(Object.fromEntries(item.roles.map(r => [r.key, data.plan.roles.find(x => x.key === r.key && !x.archived)?.key ?? ''])));
  const c = item.content;
  // ADR 0338: key dates of a repeatable module are created anew for every run (with a date), never reused
  const instance = new Set((c.instanceAnchors ?? []).map(a => a.key));
  const [anchors, setAnchors] = useState<Record<string, string>>(Object.fromEntries(item.anchors.map(a => [a.key, instance.has(a.key) ? '' : (data.plan.anchors.find(x => x.key === a.key && !x.archived)?.key ?? '')])));
  const [label, setLabel] = useState(c.repeatable ? `${c.unit ?? c.name} ${(item.runs ?? (item.installed ? 1 : 0)) + 2}` : '');
  const [dates, setDates] = useState<Record<string, string>>({});
  return <Commit onDone={onDone} label={t(publish ? 'pmgr.publishConfirm' : 'pmgr.insertConfirm')} run={() => planWrite(projectId, `/api/projects/${projectId}/plan/modules/${item.key}/${publish ? 'publish' : 'apply'}`, publish ? { expectedVersion: base.current, confirmed: true } : { expectedVersion: base.current, roles: Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, v || null])), anchors: Object.fromEntries(Object.entries(anchors).filter(([k]) => !instance.has(k)).map(([k, v]) => [k, v || null])), ...(c.repeatable && label.trim() ? { label: label.trim() } : {}), anchorDates: Object.fromEntries(Object.entries(dates).filter(([k, v]) => instance.has(k) && v)) })}>
    <h3 className="text-lg font-semibold">{c.name}</h3><p className="text-sm">{c.summary}</p>
    <Notice>{t('pmgr.moduleCounts', { tasks: c.tasks.length + c.tasks.reduce((n, t) => n + (t.subtasks?.length ?? 0), 0), notes: c.pages.length, folders: c.folders.length, lists: c.lists.length })}</Notice>
    {(c.forms.length > 0 || c.rules.length > 0 || c.events.length > 0) && <p className="text-sm">{t('pmgr.moduleExtras', { forms: c.forms.length, rules: c.rules.length, events: c.events.length })}</p>}
    {c.tools.length > 0 && <p className="text-sm">{t('pmgr.enablesTools', { tools: c.tools.map(tool => t(`tools.${tool}`)).join(', ') })}</p>}
    <ul className="list-none space-y-2 text-sm">{c.tasks.map(task => <li key={task.key}><details><summary className="min-h-11 cursor-pointer">{task.title}</summary>{task.description && <p className="whitespace-pre-wrap break-words">{task.description}</p>}{task.checklist?.map((check, i) => <p key={i}>☐ {check}</p>)}</details></li>)}{c.pages.map(page => <li key={page.key}><details><summary className="min-h-11 cursor-pointer">{page.title}</summary><pre className="whitespace-pre-wrap break-words font-sans">{page.body}</pre></details></li>)}{c.folders.map(folder => <li key={folder.key}>{folder.name}</li>)}</ul>
    {publish ? <Notice>{t('pmgr.publishHint')}</Notice> : <>
      {item.roles.map(r => <Field key={r.key} label={r.name}><Select value={roles[r.key] ?? ''} onChange={e => setRoles({ ...roles, [r.key]: e.target.value })}><option value="">{t('pmgr.createPlaceholder')}</option>{data.plan.roles.filter(x => !x.archived).map(x => <option key={x.key} value={x.key}>{x.name}</option>)}</Select></Field>)}
      {c.repeatable && <Field label={t('plan.runLabel')}><Input value={label} maxLength={60} onChange={e => setLabel(e.target.value)} data-run-label="" /></Field>}
      {item.anchors.filter(a => instance.has(a.key)).map(a => <Field key={a.key} label={label.trim() ? `${a.name} · ${label.trim()}` : a.name}><Input type="date" value={dates[a.key] ?? ''} onChange={e => setDates({ ...dates, [a.key]: e.target.value })} data-run-date={a.key} /></Field>)}
      {item.anchors.filter(a => !instance.has(a.key)).map(a => <Field key={a.key} label={a.name}><Select value={anchors[a.key] ?? ''} onChange={e => setAnchors({ ...anchors, [a.key]: e.target.value })}><option value="">{t('pmgr.createPlaceholder')}</option>{data.plan.anchors.filter(x => !x.archived).map(x => <option key={x.key} value={x.key}>{x.name}</option>)}</Select></Field>)}
      <Notice>{t('pmgr.insertHint')}</Notice>
    </>}
  </Commit>;
}
