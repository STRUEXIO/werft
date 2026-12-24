import '../../i18n/deLazy.js';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { TaskStatusDto } from '@werft/contracts';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Select } from '../../ui/ui.js';
import { t } from '../../i18n/index.js';

/** Auch aus Mein Tag nutzbar; die Auswahl ändert noch keine Aufgabe. */
export function chooseListStatus(columns: TaskStatusDto[], suggested?: string): Promise<string | null> {
  return new Promise(resolve => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let closed = false;
    const finish = (id: string | null) => {
      if (closed) return;
      closed = true;
      resolve(id);
      queueMicrotask(() => { root.unmount(); container.remove(); });
    };
    function Choice() {
      const [id, setId] = useState(suggested ?? '');
      return <Sheet open onClose={() => finish(null)} title={t('listWorkflow.moveTitle')}>
        <p className="mb-4 text-sm">{t('listWorkflow.moveHint')}</p>
        <Select className="w-full" aria-label={t('listWorkflow.choose')} value={id} onChange={e => setId(e.target.value)}>
          <option value="">{t('listWorkflow.choose')}</option>
          {columns.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => finish(null)}>{t('common.cancel')}</Button><Button disabled={!id} onClick={() => finish(id)}>{t('common.save')}</Button></div>
      </Sheet>;
    }
    root.render(<Choice />);
  });
}

/** Eine gemeinsame Zuordnung für alle Spalten vor dem Zusammenführen. */
export function chooseWorkflowMapping(source: TaskStatusDto[], target: TaskStatusDto[]): Promise<Record<string, string> | null> {
  return new Promise(resolve => {
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container); let closed = false;
    const finish = (value: Record<string, string> | null) => { if (closed) return; closed = true; resolve(value); queueMicrotask(() => { root.unmount(); container.remove(); }); };
    function Choice() {
      const [mapping, setMapping] = useState<Record<string, string>>(() => Object.fromEntries(source.map(s => [s.id, target.find(t => t.id === s.id || t.name === s.name)?.id ?? ''])));
      return <Sheet open onClose={() => finish(null)} title={t('listWorkflow.moveTitle')}>
        <p className="mb-4 text-sm">{t('listWorkflow.moveHint')}</p>
        <div className="space-y-2">{source.map(s => <label key={s.id} className="flex min-h-11 items-center gap-3"><span className="min-w-0 flex-1">{s.name}</span><Select aria-label={s.name} value={mapping[s.id]} onChange={e => setMapping({ ...mapping, [s.id]: e.target.value })}><option value="">{t('listWorkflow.choose')}</option>{target.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></label>)}</div>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => finish(null)}>{t('common.cancel')}</Button><Button disabled={source.some(s => !mapping[s.id])} onClick={() => finish(mapping)}>{t('common.save')}</Button></div>
      </Sheet>;
    }
    root.render(<Choice />);
  });
}
