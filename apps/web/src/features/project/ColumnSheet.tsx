import '../../i18n/deLazy.js';
import { useState, type FormEvent } from 'react';
import type { TaskStatusDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { ApiError, newOpId } from '../../platform/api.js';
import { upsertStatus } from '../../platform/realtime.js';
import { useProjectSnapshot } from '../../platform/queries.js';
import { outbox } from '../../platform/sync.js';
import { StatusRules } from './StatusRules.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Input, Notice } from '../../ui/ui.js';

type Category = TaskStatusDto['category'];
const CATEGORIES: Category[] = ['active', 'done'];

/**
 * ADR 0126 (Nachprüfung 0.111 U01 Stufe 1): Spalte bearbeiten – Name frei, Bedeutung sichtbar und wählbar. Der Text sagt die
 * Wirkung bei künftigen Spaltenwechseln. Bestehende Abschlussdaten bleiben beim Umkonfigurieren erhalten.
 */
export function ColumnSheet({ projectId, status, statuses, cards, onClose }: { projectId: string; status: TaskStatusDto; statuses: TaskStatusDto[]; cards: number; onClose: () => void }) {
  const snap = useProjectSnapshot(projectId);
  const lead = snap.data?.project.role === 'lead';
  const [name, setName] = useState(status.name);
  const [category, setCategory] = useState<Category>(status.category === 'done' ? 'done' : 'active');
  const [busy, setBusy] = useState(false);
  const [opId] = useState(newOpId);
  const blocked = (c: Category): string | null => c === 'done' && statuses.some(s => s.id !== status.id && s.category === 'done') ? t('column.oneDone') : null;
  async function save(e: FormEvent) {
    e.preventDefault();
    const patch: Record<string, unknown> = {};
    if (name.trim() && name.trim() !== status.name) patch.name = name.trim();
    if ((category === 'done') !== (status.category === 'done')) patch.category = category;
    if (!Object.keys(patch).length) return onClose();
    setBusy(true);
    try {
      upsertStatus(projectId, await outbox.enqueue<TaskStatusDto>({ opId, kind: 'status.update', projectId, method: 'PATCH', url: `/api/statuses/${status.id}`, body: { opId, expectedVersion: status.version, patch } }));
      onClose();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('column.title', { name: status.name })} tinted>
      <form onSubmit={save} className="sheet-surface mb-4 space-y-4" data-column-sheet="">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t('column.name')}</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} data-column-name="" />
        </label>
        <fieldset className="space-y-1 text-sm">
          <legend className="mb-1 font-medium">{t('column.meaning')}</legend>
          {CATEGORIES.map((c) => {
            const why = blocked(c);
            return (
              <label key={c} className={`flex items-start gap-3 rounded-lg border p-3 ${category === c ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/5' : 'border-zinc-200 dark:border-zinc-700'} ${why ? 'opacity-60' : 'cursor-pointer'}`}>
                <input type="radio" name="meaning" className="mt-0.5 size-4 accent-[var(--color-accent)]" checked={category === c} disabled={!!why} onChange={() => setCategory(c)} data-meaning={c} />
                <span className="min-w-0">
                  <span className="block font-medium">{t(`column.cat.${c}`)}</span>
                  <span className="block text-zinc-600 dark:text-zinc-400">{t(`column.effect.${c}`)}</span>
                  {why && <span className="mt-1 block text-xs text-zinc-500">{why}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
        <Notice>{t('column.hint')}</Notice>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()} data-column-save="">
            {t('common.save')}
          </Button>
        </div>
      </form>
      {/* ADR 0170 (W3): Voraussetzungen – nur Leitung */}
      {lead && <StatusRules projectId={projectId} status={status} fields={snap.data?.fields ?? []} />}
    </Sheet>
  );
}
