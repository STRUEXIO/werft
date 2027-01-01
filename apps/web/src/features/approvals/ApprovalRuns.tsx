import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Plus, Trash2, Workflow } from 'lucide-react';
import { RUN_APPROVERS_MAX, RUN_STEPS_MAX, type ApprovalKind, type ApprovalRunDto, type RunStepMode } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { nameOr } from '../../platform/names.js';
import { queryClient, useMe, useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Select } from '../../ui/ui.js';

/**
 * Approval procedure (G10, ADR 0086): ordered levels via explicit approvals – “all” or “one person is
 * sufficient” The approvals themselves continue to appear in the approval block; here are levels, status,
 * representation and withdrawal.
 */
export const runsKey = (pid: string, id: string) => ['p', pid, 'approvalRuns', id];
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : t('error.generic'), { kind: 'error' });
const reload = (pid: string, id: string) => {
  void queryClient.invalidateQueries({ queryKey: runsKey(pid, id) });
  void queryClient.invalidateQueries({ queryKey: ['p', pid, 'approvals'] });
};

export function ApprovalRuns({ projectId, kind, targetId, title, startOpen, onStartClose }: { projectId: string; kind: ApprovalKind; targetId: string; title: string; startOpen: boolean; onStartClose: () => void }) {
  const q = useQuery({ queryKey: runsKey(projectId, targetId), queryFn: () => api.get<{ items: ApprovalRunDto[] }>(`/api/projects/${projectId}/approval-runs?kind=${kind}&id=${targetId}`), staleTime: 5000 });
  const snap = useProjectSnapshot(projectId).data;
  const me = useMe().data?.user.id ?? '';
  const names = new Map((snap?.members ?? []).map((m) => [m.userId, m.name]));
  const lead = snap?.project.role === 'lead';
  const runs = q.data?.items ?? [];
  const latest = runs[0];
  return (
    <>
      {latest && <RunCard pid={projectId} run={latest} names={names} canManage={latest.createdBy === me || lead} older={runs.length - 1} />}
      {startOpen && <StartSheet projectId={projectId} kind={kind} targetId={targetId} title={title} me={me} onClose={onStartClose} />}
    </>
  );
}

function RunCard({ pid, run, names, canManage, older }: { pid: string; run: ApprovalRunDto; names: Map<string, string>; canManage: boolean; older: number }) {
  const [sub, setSub] = useState<{ approvalId: string; name: string } | null>(null);
  async function withdraw() {
    try {
      await api.post(`/api/projects/${pid}/approval-runs/${run.id}/withdraw`, { opId: newOpId() });
      reload(pid, run.targetId);
    } catch (x) {
      fail(x);
    }
  }
  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 p-3 text-sm dark:border-zinc-800" data-run={run.state}>
      <p className="flex flex-wrap items-center gap-2">
        <Workflow className="size-4 shrink-0" aria-hidden />
        <span className="font-medium">{t(`run.state.${run.state}` as MessageKey)}</span>
        {run.versionNumber !== null && <span className="text-xs text-zinc-500">{t(run.kind === 'file' ? 'approval.fileVersion' : 'approval.pageVersion', { n: run.versionNumber })}</span>}
        {older > 0 && <span className="text-xs text-zinc-500">{t('run.older', { n: older })}</span>}
      </p>
      <ol className="flex flex-wrap items-center gap-1" aria-label={t('run.steps')}>
        {run.steps.map((s, i) => (
          <li key={i} className="flex items-center gap-1">
            {i > 0 && <ArrowRight className="size-3 text-zinc-400" aria-hidden />}
            <span className={`rounded-full px-2 py-0.5 text-xs ${s.state === 'approved' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : s.state === 'active' ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' : s.state === 'changes' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'}`} data-run-step={s.state}>
              {s.name} · {t(`run.mode.${s.mode}` as MessageKey)}
            </span>
          </li>
        ))}
      </ol>
      {run.state === 'running' && run.steps[run.currentStep] && (
        <ul className="space-y-1 text-xs">
          {run.steps[run.currentStep]!.approvals.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <span>{nameOr(names, a.approverId)}</span>
              <span className="text-zinc-500">{t(`run.approval.${a.state}` as MessageKey)}</span>
              {a.state === 'pending' && canManage && !run.restartRequired && (
                <Button variant="ghost" onClick={() => setSub({ approvalId: a.id, name: nameOr(names, a.approverId) })} aria-label={t('run.substituteFor', { name: nameOr(names, a.approverId) })}>
                  {t('run.substitute')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {run.blocked && <p className="text-xs text-amber-800 dark:text-amber-300">{t(run.restartRequired ? (canManage ? 'run.restartRequired' : 'run.restartContact') : 'run.blocked')}</p>}
      {run.changedSince && <p className="text-xs text-amber-800 dark:text-amber-300" data-run-changed="">{t('run.changedSince')}</p>}
      {run.followUp && <p className="text-xs text-zinc-600 dark:text-zinc-400">{t(run.followTaskId ? 'run.followDone' : 'run.followWaiting', { title: run.followUp })}</p>}
      {run.state === 'running' && canManage && (
        <Button variant="ghost" onClick={() => void withdraw()}>
          {t('run.withdraw')}
        </Button>
      )}
      {sub && <SubstituteSheet pid={pid} run={run} approvalId={sub.approvalId} name={sub.name} onClose={() => setSub(null)} />}
    </div>
  );
}

function SubstituteSheet({ pid, run, approvalId, name, onClose }: { pid: string; run: ApprovalRunDto; approvalId: string; name: string; onClose: () => void }) {
  const snap = useProjectSnapshot(pid).data;
  const step = run.steps[run.currentStep]!;
  const taken = new Set(step.approvals.filter((a) => a.state !== 'withdrawn').map((a) => a.approverId));
  const people = (snap?.members ?? []).filter((m) => !m.viaLink && m.userId !== run.createdBy && !taken.has(m.userId));
  const [userId, setUserId] = useState('');
  const [reason, setReason] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api.post(`/api/projects/${pid}/approval-runs/${run.id}/substitute`, { opId: newOpId(), approvalId, userId, reason: reason.trim() });
      reload(pid, run.targetId);
      onClose();
    } catch (x) {
      fail(x);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('run.substituteFor', { name })}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3" data-run-substitute="">
        <Field label={t('run.substituteWho')}>
          <Select value={userId} onChange={(e) => setUserId(e.target.value)} required>
            <option value="">{t('approval.whoPick')}</option>
            {people.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('run.reason')}>
          <Input required value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <p className="text-xs text-zinc-500">{t('run.substituteHint')}</p>
        <Button type="submit" variant="primary" disabled={!userId || !reason.trim()}>
          {t('run.substitute')}
        </Button>
      </form>
    </Sheet>
  );
}

type StepF = { name: string; mode: RunStepMode; approverIds: string[] };

function StartSheet({ projectId, kind, targetId, title, me, onClose }: { projectId: string; kind: ApprovalKind; targetId: string; title: string; me: string; onClose: () => void }) {
  const snap = useProjectSnapshot(projectId).data;
  // N01: Link guests do not accept binding; the starting person does not himself
  const people = (snap?.members ?? []).filter((m) => m.userId !== me && !m.viaLink);
  const rights = useRights();
  // ADR 0087: Proposal from the template (people from the roles) – freely changeable, nothing starts by itself
  const preset = snap?.project.approvalPreset;
  const [steps, setSteps] = useState<StepF[]>(() =>
    preset?.length
      ? preset.map((p) => ({ name: p.name, mode: p.mode, approverIds: p.approverIds.filter((u) => people.some((m) => m.userId === u)) }))
      : [
          { name: t('run.defaultStep1'), mode: 'all', approverIds: [] },
          { name: t('run.defaultStep2'), mode: 'any', approverIds: [] },
        ],
  );
  const [followUp, setFollowUp] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (i: number, s: Partial<StepF>) => setSteps((xs) => xs.map((x, j) => (j === i ? { ...x, ...s } : x)));
  const toggle = (i: number, uid: string) => set(i, { approverIds: steps[i]!.approverIds.includes(uid) ? steps[i]!.approverIds.filter((x) => x !== uid) : [...steps[i]!.approverIds, uid].slice(0, RUN_APPROVERS_MAX) });
  const ok = steps.length > 0 && steps.every((s) => s.name.trim() && s.approverIds.length > 0);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ok) return;
    setBusy(true);
    try {
      await api.post(`/api/projects/${projectId}/approval-runs`, { opId: newOpId(), id: newUuid(), kind, targetId, steps: steps.map((s) => ({ ...s, name: s.name.trim() })), dueDate: due || null, ...(followUp.trim() ? { followUp: followUp.trim() } : {}) });
      reload(projectId, targetId);
      toast(t('run.started'));
      onClose();
    } catch (x) {
      fail(x);
    } finally {
      setBusy(false);
    }
  }
  if (!rights.edit || rights.guest) return null;
  return (
    <Sheet open onClose={onClose} title={t('run.startTitle', { title })} wide>
      <form onSubmit={(e) => void submit(e)} className="space-y-4" data-run-start="">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('run.intro')}</p>
        {preset?.length ? <p className="text-xs text-zinc-500" data-run-preset="">{t('run.presetHint')}</p> : null}
        {steps.map((s, i) => (
          <fieldset key={i} className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-run-step-form={i + 1}>
            <legend className="px-1 text-xs font-semibold text-zinc-500">{t('run.stepN', { n: i + 1 })}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_14rem_auto]">
              <Input value={s.name} maxLength={80} onChange={(e) => set(i, { name: e.target.value })} aria-label={t('run.stepName', { n: i + 1 })} />
              <Select value={s.mode} onChange={(e) => set(i, { mode: e.target.value as RunStepMode })} aria-label={t('run.stepMode', { n: i + 1 })}>
                <option value="all">{t('run.mode.all')}</option>
                <option value="any">{t('run.mode.any')}</option>
              </Select>
              {steps.length > 1 && (
                <Button variant="ghost" onClick={() => setSteps((xs) => xs.filter((_, j) => j !== i))} aria-label={t('run.removeStep', { n: i + 1 })}>
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {people.map((m) => (
                <label key={m.userId} className="flex min-h-9 items-center gap-2 text-sm">
                  <input type="checkbox" checked={s.approverIds.includes(m.userId)} onChange={() => toggle(i, m.userId)} />
                  {m.name}
                  {m.role === 'guest' ? ` (${t('approval.guest')})` : ''}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {steps.length < RUN_STEPS_MAX && (
          <Button variant="ghost" onClick={() => setSteps((xs) => [...xs, { name: '', mode: 'all', approverIds: [] }])}>
            <Plus className="size-4" aria-hidden /> {t('run.addStep')}
          </Button>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('run.followUp')} hint={t('run.followUpHint')}>
            <Input value={followUp} maxLength={500} onChange={(e) => setFollowUp(e.target.value)} />
          </Field>
          <Field label={t('approval.due')}>
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <p className="text-xs text-zinc-500">{t('approval.legal')}</p>
        <Button type="submit" variant="primary" busy={busy} disabled={!ok}>
          {t('run.start')}
        </Button>
      </form>
    </Sheet>
  );
}
