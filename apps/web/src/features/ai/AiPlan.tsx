import '../../i18n/deLazy.js';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Diamond, FileSpreadsheet, FileText, Paperclip, Sparkles, X } from 'lucide-react';
import { AI_PLAN_MAX_MATERIAL, type AiPlanDto, type AiPlanMaterialDto, type ImportTasksResult, type ProjectDto, type ProjectSnapshotDto } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { Button, Input, Notice, Select } from '../../ui/ui.js';
import { createFolderNow, uploadFiles } from '../files/fileActions.js';

/** ADR 0336: a file attached to the plan – read on the server, kept here until it goes into the new project */
type Attached = { key: string; file: File; state: 'reading' | 'ok' | 'error'; dto?: AiPlanMaterialDto; error?: string };
const ACCEPT = '.xlsx,.xlsm,.csv,.tsv,.ods,.docx,.odt,.pdf,.txt,.md,.pptx,.odp';

async function readOnServer(workspaceId: string, file: File): Promise<AiPlanMaterialDto> {
  const res = await fetch(`/api/workspaces/${workspaceId}/ai/plan/material`, { method: 'POST', credentials: 'same-origin', headers: { 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(file.name), 'content-type': file.type || 'application/octet-stream' }, body: file });
  const body = (await res.json().catch(() => null)) as (AiPlanMaterialDto & { message?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.message ?? t('error.generic'));
  return body;
}

type Pick = { lists: Set<number>; tasks: Set<string>; events: Set<number> };
const tk = (l: number, i: number) => `${l}:${i}`;

/**
 * ADR 0329: „Mit KI planen“ next to the templates – name, description and key date; the AI drafts lists, tasks with
 * due dates (milestones marked) and dates. The person picks what fits; Werft creates the project through the normal
 * endpoints and – if wanted – switches on the AI journal and notes the plan there.
 */
export function AiPlan({ workspaceId, journalAllowed, onDone }: { workspaceId: string; journalAllowed: boolean; onDone: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [keyDate, setKeyDate] = useState('');
  const [busy, setBusy] = useState<'' | 'draft' | 'create'>('');
  const [step, setStep] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<AiPlanDto | null>(null);
  const [pick, setPick] = useState<Pick>({ lists: new Set(), tasks: new Set(), events: new Set() });
  const [journal, setJournal] = useState<'off' | 'daily' | 'weekly'>('weekly');
  const [moments, setMoments] = useState(true);
  const [files, setFiles] = useState<Attached[]>([]);
  const [keepFiles, setKeepFiles] = useState(true);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const ready = files.filter((f) => f.state === 'ok');

  function attach(list: Iterable<File>) {
    const room = AI_PLAN_MAX_MATERIAL - files.length;
    const add = [...list].slice(0, Math.max(0, room)).map((file): Attached => ({ key: newUuid(), file, state: 'reading' }));
    if (!add.length) return;
    setFiles((fs) => [...fs, ...add]);
    for (const a of add)
      readOnServer(workspaceId, a.file).then(
        (dto) => setFiles((fs) => fs.map((x) => (x.key === a.key ? { ...x, state: 'ok', dto } : x))),
        (e: unknown) => setFiles((fs) => fs.map((x) => (x.key === a.key ? { ...x, state: 'error', error: e instanceof Error ? e.message : t('error.generic') } : x))),
      );
  }

  async function draft() {
    setBusy('draft');
    setError(null);
    try {
      const p = await api.post<AiPlanDto>(`/api/workspaces/${workspaceId}/ai/plan`, { name: name.trim(), description: description.trim(), ...(keyDate ? { keyDate } : {}), ...(ready.length ? { materialIds: ready.map((f) => f.dto!.id) } : {}) });
      setPlan(p);
      setPick({ lists: new Set(p.lists.map((_, i) => i)), tasks: new Set(p.lists.flatMap((l, i) => l.tasks.map((_, j) => tk(i, j)))), events: new Set(p.events.map((_, i) => i)) });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
    } finally {
      setBusy('');
    }
  }

  async function create() {
    if (!plan) return;
    setBusy('create');
    setError(null);
    try {
      setStep(t('aiPlan.stepProject'));
      const project = await api.post<ProjectDto>(`/api/workspaces/${workspaceId}/projects`, { opId: newOpId(), name: name.trim() });
      const snap = await api.get<ProjectSnapshotDto>(`/api/projects/${project.id}/snapshot`);
      const lists = plan.lists.map((l, i) => ({ ...l, i })).filter((l) => pick.lists.has(l.i) && l.tasks.some((_, j) => pick.tasks.has(tk(l.i, j))));
      for (const [n, l] of lists.entries()) {
        setStep(t('aiPlan.stepList', { name: l.name }));
        // the project starts with one empty list – the first planned list takes it over
        let listId: string;
        const first = snap.lists[0];
        if (n === 0 && first) {
          await api.patch(`/api/lists/${first.id}`, { opId: newOpId(), expectedVersion: first.version, patch: { name: l.name } });
          listId = first.id;
        } else {
          listId = newUuid();
          await api.post(`/api/projects/${project.id}/lists`, { opId: newOpId(), id: listId, name: l.name });
        }
        const tasks = l.tasks.filter((_, j) => pick.tasks.has(tk(l.i, j)));
        const r = await api.post<ImportTasksResult>(`/api/projects/${project.id}/tasks/import`, {
          opId: newOpId(),
          listId,
          source: 'text',
          memberMap: {},
          plan: { columns: [{ key: 'c', title: 'Offen' }], labels: [], members: [], tasks: tasks.map((x, j) => ({ key: `k${j}`, columnKey: 'c', title: x.title, description: x.note ?? '', dueDate: x.due, memberKeys: [] })) },
        });
        for (const [j, x] of tasks.entries()) {
          const made = r.items[j];
          if (x.milestone && made) await api.patch(`/api/tasks/${made.id}`, { opId: newOpId(), expectedVersion: made.version, patch: { milestone: true } }).catch(() => null);
        }
      }
      const events = plan.events.filter((_, i) => pick.events.has(i));
      if (events.length) {
        setStep(t('aiPlan.stepEvents'));
        const p = await api.get<ProjectDto>(`/api/projects/${project.id}`);
        if (!p.tools.includes('events')) await api.patch(`/api/projects/${project.id}`, { opId: newOpId(), expectedVersion: p.version, patch: { tools: [...p.tools, 'events'] } });
        for (const e of events) {
          const when = e.time ? { allDay: false, startDay: e.day, startTime: e.time, endDay: e.day, endTime: `${String(Math.min(23, Number(e.time.slice(0, 2)) + 1)).padStart(2, '0')}${e.time.slice(2)}` } : { allDay: true, startDay: e.day };
          await api.post(`/api/projects/${project.id}/events`, { opId: newOpId(), id: newUuid(), title: e.title, when }).catch(() => null);
        }
      }
      // ADR 0336: the attached files as the project's basis – folder „Grundlagen“ in the files
      if (keepFiles && ready.length) {
        setStep(t('aiPlan.stepFiles'));
        const p = await api.get<ProjectDto>(`/api/projects/${project.id}`);
        if (!p.tools.includes('files')) await api.patch(`/api/projects/${project.id}`, { opId: newOpId(), expectedVersion: p.version, patch: { tools: [...p.tools, 'files'] } });
        const folder = await createFolderNow(project.id, t('aiPlan.folder'), null, null).catch(() => null);
        uploadFiles(project.id, folder?.id ?? null, ready.map((f) => f.file), undefined, { folderName: folder?.name });
      }
      setStep(t('aiPlan.stepJournal'));
      await api.post(`/api/projects/${project.id}/ai/plan/note`, { resultId: plan.resultId, ...(journalAllowed ? { journal, events: moments } : {}) }).catch(() => null);
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(workspaceId) });
      onDone();
      await navigate({ to: '/p/$projectId', params: { projectId: project.id } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('error.generic'));
      setBusy('');
      setStep('');
    }
  }

  const toggle = (key: keyof Pick, v: number | string, on: boolean) =>
    setPick((p) => {
      const n = new Set(p[key] as Set<number | string>);
      if (on) n.add(v);
      else n.delete(v);
      return { ...p, [key]: n };
    });
  const count = plan ? [...pick.tasks].filter((k) => pick.lists.has(Number(k.split(':')[0]))).length : 0;

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-8" data-ai-plan="">
      <h3 className="flex items-center gap-2 text-xl font-semibold"><Sparkles className="size-5 text-violet-600" aria-hidden />{t('aiPlan.title')}</h3>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('aiPlan.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <label className="block text-sm font-medium">
          {t('bp.name')}
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="mt-1" placeholder={t('aiPlan.namePlaceholder')} data-ai-plan-name="" />
        </label>
        <label className="block text-sm font-medium">
          {t('aiPlan.keyDate')}
          <Input type="date" value={keyDate} onChange={(e) => setKeyDate(e.target.value)} className="mt-1" data-ai-plan-date="" />
        </label>
      </div>
      <label className="block text-sm font-medium">
        {t('aiPlan.description')}
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={5} maxLength={6000} placeholder={t('aiPlan.descriptionPlaceholder')} className="mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm dark:border-zinc-700 dark:bg-zinc-900" data-ai-plan-description="" />
      </label>
      <div
        className={`space-y-2 rounded-xl border border-dashed p-3 text-sm ${over ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/30' : 'border-zinc-300 dark:border-zinc-700'}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          attach(e.dataTransfer.files);
        }}
        data-ai-plan-files=""
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" disabled={files.length >= AI_PLAN_MAX_MATERIAL} onClick={() => picker.current?.click()} data-ai-plan-attach="">
            <Paperclip className="size-4" aria-hidden /> {t('aiPlan.attach')}
          </Button>
          <span className="text-zinc-500">{t('aiPlan.attachHint', { n: AI_PLAN_MAX_MATERIAL })}</span>
          <input ref={picker} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} onChange={(e) => (attach(e.target.files ?? []), (e.target.value = ''))} data-ai-plan-input="" />
        </div>
        {!!files.length && (
          <ul className="space-y-1">
            {files.map((f) => (
              <li key={f.key} className="flex items-center gap-2" data-ai-plan-file={f.state}>
                {f.dto?.kind === 'table' || /\.(xlsx|xlsm|csv|tsv|ods)$/i.test(f.file.name) ? <FileSpreadsheet className="size-4 shrink-0 text-emerald-700" aria-hidden /> : <FileText className="size-4 shrink-0 text-zinc-500" aria-hidden />}
                <span className="min-w-0 truncate font-medium">{f.file.name}</span>
                <span className={`min-w-0 flex-1 truncate text-xs ${f.state === 'error' ? 'text-red-700 dark:text-red-400' : 'text-zinc-500'}`}>
                  {f.state === 'reading' ? t('aiPlan.reading') : f.state === 'error' ? f.error : f.dto!.kind === 'table' ? t('aiPlan.readTable', { sheets: f.dto!.sheets, rows: f.dto!.rows }) : t('aiPlan.readText', { n: f.dto!.chars.toLocaleString() })}
                  {f.dto?.truncated ? ` · ${t('aiPlan.truncated')}` : ''}
                </span>
                <button type="button" className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => setFiles((fs) => fs.filter((x) => x.key !== f.key))} aria-label={t('aiPlan.remove', { name: f.file.name })}>
                  <X className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {!!ready.length && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={keepFiles} onChange={(e) => setKeepFiles(e.target.checked)} data-ai-plan-keep="" />
            {t('aiPlan.keepFiles', { folder: t('aiPlan.folder') })}
          </label>
        )}
      </div>
      <Button variant={plan ? 'secondary' : 'primary'} busy={busy === 'draft'} disabled={!!busy || !name.trim() || files.some((f) => f.state === 'reading') || (description.trim().length < 20 && !ready.length)} onClick={() => void draft()} data-ai-plan-draft="">
        <Sparkles className="size-4" aria-hidden /> {t(plan ? 'aiPlan.again' : 'aiPlan.draft')}
      </Button>
      {error && <Notice kind="error">{error}</Notice>}
      {plan && (
        <div className="space-y-4" data-ai-plan-preview="">
          <div className="grid gap-3 md:grid-cols-2">
            {plan.lists.map((l, i) => (
              <section key={i} className={`space-y-2 rounded-xl border p-3 ${pick.lists.has(i) ? 'border-zinc-200 dark:border-zinc-700' : 'border-dashed border-zinc-300 opacity-60 dark:border-zinc-700'}`}>
                <label className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={pick.lists.has(i)} onChange={(e) => toggle('lists', i, e.target.checked)} />
                  {l.name}
                </label>
                <ul className="space-y-1 text-sm">
                  {l.tasks.map((x, j) => (
                    <li key={j}>
                      <label className="flex items-start gap-2">
                        <input type="checkbox" className="mt-1" disabled={!pick.lists.has(i)} checked={pick.tasks.has(tk(i, j))} onChange={(e) => toggle('tasks', tk(i, j), e.target.checked)} />
                        <span>
                          {x.milestone && <Diamond className="mr-1 inline size-3.5 text-violet-600" aria-label={t('aiPlan.milestone')} />}
                          <span className={x.milestone ? 'font-medium' : ''}>{x.title}</span>
                          {x.due && <span className="text-zinc-500"> · {formatDue(x.due)}</span>}
                          {x.note && <span className="block text-xs text-zinc-500">{x.note}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {!!plan.events.length && (
            <section className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
              <h4 className="text-sm font-semibold">{t('aiPlan.events')}</h4>
              <ul className="space-y-1 text-sm">
                {plan.events.map((e, i) => (
                  <li key={i}>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={pick.events.has(i)} onChange={(ev) => toggle('events', i, ev.target.checked)} />
                      {e.title} <span className="text-zinc-500">· {formatDue(e.day)}{e.time ? ` ${e.time}` : ''}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {journalAllowed && (
            <section className="space-y-2 rounded-xl border border-violet-200 bg-violet-50/60 p-3 text-sm dark:border-violet-900 dark:bg-violet-950/30" data-ai-plan-journal="">
              <label className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t('aiPlan.journal')}</span>
                <Select value={journal} onChange={(e) => setJournal(e.target.value as typeof journal)} className="w-auto">
                  <option value="off">{t('aiJournal.mode.off')}</option>
                  <option value="weekly">{t('aiJournal.mode.weekly')}</option>
                  <option value="daily">{t('aiJournal.mode.daily')}</option>
                </Select>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={moments} onChange={(e) => setMoments(e.target.checked)} />
                {t('aiJournal.events')}
              </label>
              <p className="text-xs text-zinc-500">{t('aiPlan.journalHint')}</p>
            </section>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" busy={busy === 'create'} disabled={!!busy || !count} onClick={() => void create()} data-ai-plan-create="">
              {t('aiPlan.create', { n: count })}
            </Button>
            {step && <span className="text-sm text-zinc-500" aria-live="polite">{step}</span>}
            <span className="text-xs text-zinc-500">{t('aiNote.via', { host: plan.host, model: plan.model })}</span>
          </div>
        </div>
      )}
    </div>
  );
}
