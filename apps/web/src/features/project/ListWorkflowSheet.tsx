import '../../i18n/deLazy.js';
import { useState } from 'react';
import type { ProjectSnapshotDto, TaskListDto } from '@werft/contracts';
import { newOpId } from '../../platform/api.js';
import { outbox } from '../../platform/sync.js';
import { keys, queryClient } from '../../platform/queries.js';
import { t } from '../../i18n/index.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Notice, Select } from '../../ui/ui.js';
import ListAppearance from './ListAppearance.js';
import { listStatuses } from './listWorkflow.js';

export default function ListWorkflowSheet({ list, snapshot, onClose, onFields, onAutomations }: {
  list: TaskListDto; snapshot: ProjectSnapshotDto; onClose: () => void; onFields: () => void; onAutomations: () => void;
}) {
  const [own, setOwn] = useState(!!list.ownWorkflow);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const source = listStatuses(snapshot.statuses, list);
  const defaults = listStatuses(snapshot.statuses);
  const restore = list.ownWorkflow && !own;
  async function save() {
    setBusy(true); setError('');
    const opId = newOpId();
    try {
      await outbox.enqueue({ opId, kind: 'list.workflow', projectId: list.projectId, method: 'PUT', url: `/api/lists/${list.id}/workflow`, body: { opId, expectedVersion: list.version, own, mapping } });
      await queryClient.invalidateQueries({ queryKey: keys.snapshot(list.projectId) });
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : t('error.generic')); }
    finally { setBusy(false); }
  }
  return <Sheet open onClose={onClose} title={t('listWorkflow.title', { name: list.name ?? t('list.default') })} tinted>
    <div className="space-y-4">
      <div className="sheet-surface space-y-3">
      <p className="text-sm text-zinc-500">{t('listWorkflow.intro')}</p>
      <label className="flex min-h-11 items-center gap-3"><input type="radio" checked={!own} onChange={() => setOwn(false)} name="workflow" />{t('listWorkflow.shared')}</label>
      <label className="flex min-h-11 items-center gap-3"><input type="radio" checked={own} onChange={() => setOwn(true)} name="workflow" />{t('listWorkflow.own')}</label>
      {restore && <div className="space-y-2"><Notice>{t('listWorkflow.mapping')}</Notice>{source.map(s => <label key={s.id} className="flex min-h-11 items-center gap-2"><span className="flex-1">{s.name}</span><Select aria-label={s.name} value={mapping[s.id] ?? ''} onChange={e => setMapping({ ...mapping, [s.id]: e.target.value })}><option value="">{t('listWorkflow.choose')}</option>{defaults.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></label>)}</div>}
      {error && <Notice kind="error">{error}</Notice>}
      <Button busy={busy} onClick={() => void save()} disabled={own === !!list.ownWorkflow || !!restore && source.some(s => !mapping[s.id])}>{t('common.save')}</Button>
      </div>
      <div className="sheet-surface flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onFields}>{t('fields.title')}</Button>
        {snapshot.project.role === 'lead' && <Button variant="secondary" onClick={onAutomations}>{t('listWorkflow.automations')}</Button>}
      </div>
      <details className="sheet-surface"><summary className="min-h-11 cursor-pointer text-sm font-medium">{t('listAppearance.title')}</summary><ListAppearance list={list} onDone={onClose}/></details>
      <Notice>{t('listWorkflow.completion')}</Notice>
    </div>
  </Sheet>;
}
