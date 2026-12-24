import '../../i18n/deLazy.js';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { APPROVAL_RULE_REFS, BUILTIN_RULE_FIELDS, type CustomFieldDto, type StatusRuleDto, type StatusRuleKind, type TaskStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Button, Select } from '../../ui/ui.js';
import { fieldLabel, useStatusRules } from './transitions.js';

const KINDS: StatusRuleKind[] = ['assignee', 'predecessors', 'approval', 'field'];

/** ADR 0170 (W3): Requirements of a column – only the project management maintains them (server checks the right) */
export function StatusRules({ projectId, status, fields }: { projectId: string; status: TaskStatusDto; fields: CustomFieldDto[] }) {
  const q = useStatusRules(projectId);
  const rules = (q.data?.items ?? []).filter((r) => r.statusId === status.id);
  const [kind, setKind] = useState<StatusRuleKind>('assignee');
  const [ref, setRef] = useState<string>('dueDate');
  const [approvalRef, setApprovalRef] = useState<string>('task');
  const [mode, setMode] = useState<'block' | 'hint'>('block');
  const [exception, setException] = useState(false);
  const [busy, setBusy] = useState(false);
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'statusRules'] });
    void queryClient.invalidateQueries({ queryKey: ['p', projectId, 'transitions'] });
  };
  const label = (r: Pick<StatusRuleDto, 'kind' | 'ref'>) =>
    r.kind === 'field'
      ? t('rules.kind.field', { name: fieldLabel(r.ref, fields) })
      : r.kind === 'approval'
        ? t(`rules.approval.${(r.ref ?? 'task') as 'task'}`)
        : t(`rules.kind.${r.kind}` as 'rules.kind.assignee');
  async function add() {
    setBusy(true);
    try {
      await api.post(`/api/projects/${projectId}/status-rules`, { opId: newOpId(), id: newUuid(), statusId: status.id, kind, ref: kind === 'field' ? ref : kind === 'approval' ? approvalRef : null, mode, exception });
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('task.failed'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  async function remove(r: StatusRuleDto) {
    try {
      await api.del(`/api/projects/${projectId}/status-rules/${r.id}`, { opId: newOpId() });
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('task.failed'), { kind: 'error' });
    }
  }
  return (
    <section className="sheet-surface space-y-3 text-sm" data-status-rules={status.id}>
      <h3 className="font-semibold">{t('rules.title', { name: status.name })}</h3>
      <p className="text-zinc-600 dark:text-zinc-400">{t('rules.intro')}</p>
      {rules.length === 0 ? (
        <p className="text-zinc-500">{t('rules.none')}</p>
      ) : (
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rules.map((r) => (
            <li key={r.id} className="flex min-h-11 items-center gap-2 py-1" data-status-rule={r.kind}>
              <span className="min-w-0 flex-1">
                <span className="block">{label(r)}</span>
                <span className="block text-xs text-zinc-500">
                  {t(`rules.mode.${r.mode}`)}
                  {r.exception ? ` · ${t('rules.exception')}` : ''}
                </span>
                {r.broken && <span className="block text-xs text-red-700 dark:text-red-300" data-rule-broken="">{t('rules.brokenShort')}</span>}
              </span>
              <button type="button" onClick={() => void remove(r)} aria-label={t('rules.remove', { name: label(r) })} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Select aria-label={t('rules.pickKind')} value={kind} onChange={(e) => setKind(e.target.value as StatusRuleKind)} data-rule-kind="">
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {k === 'field' ? t('rules.kind.field', { name: '…' }) : t(`rules.kind.${k}` as 'rules.kind.assignee')}
            </option>
          ))}
        </Select>
        {kind === 'field' && (
          <Select aria-label={t('rules.pickField')} value={ref} onChange={(e) => setRef(e.target.value)} data-rule-field="">
            {[...BUILTIN_RULE_FIELDS, ...fields.map((f) => f.id)].map((f) => (
              <option key={f} value={f}>
                {fieldLabel(f, fields)}
              </option>
            ))}
          </Select>
        )}
        {/* W-R04 (ADR 0173): Select purchase explicitly */}
        {kind === 'approval' && (
          <Select aria-label={t('rules.pickApproval')} value={approvalRef} onChange={(e) => setApprovalRef(e.target.value)} data-rule-approval="">
            {APPROVAL_RULE_REFS.map((r) => (
              <option key={r} value={r}>
                {t(`rules.approvalRef.${r}`)}
              </option>
            ))}
          </Select>
        )}
        <Select aria-label={t('rules.pickMode')} value={mode} onChange={(e) => setMode(e.target.value as 'block' | 'hint')} data-rule-mode="">
          <option value="block">{t('rules.mode.block')}</option>
          <option value="hint">{t('rules.mode.hint')}</option>
        </Select>
      </div>
      {mode === 'block' && (
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-4" checked={exception} onChange={(e) => setException(e.target.checked)} />
          {t('rules.exception')}
        </label>
      )}
      <Button onClick={() => void add()} busy={busy} data-rule-add="">
        {t('rules.add')}
      </Button>
    </section>
  );
}
