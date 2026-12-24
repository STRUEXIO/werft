import { useRef, useState } from 'react';
import type { AnchorShiftDto, ProjectPlanDto } from '@werft/contracts';
import { formatDue, t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { toast } from '../../platform/toast.js';
import { Button, Input } from '../../ui/ui.js';
import { planWrite } from './planActions.js';
export function AnchorRow({ projectId, anchor, version, onDone, onFail }: { projectId: string; anchor: ProjectPlanDto['anchors'][number]; version: number; onDone: () => unknown; onFail: (e: unknown) => void }) {
  const [date, setDate] = useState(anchor.date ?? '');
  const baseVersion = useRef(version);
  const [preview, setPreview] = useState<AnchorShiftDto | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = (date || null) !== anchor.date;
  async function check() {
    try {
      setPreview(await api.get<AnchorShiftDto>(`/api/projects/${projectId}/anchors/${anchor.key}/preview${date ? `?date=${date}` : ''}`));
    } catch (e) {
      onFail(e);
    }
  }
  async function apply() {
    setBusy(true);
    try {
      const r = await planWrite<{ shift: AnchorShiftDto }>(projectId, `/api/projects/${projectId}/anchors/${anchor.key}`, { expectedVersion: baseVersion.current, date: date || null }, 'PUT');
      setPreview(null);
      await onDone();
      toast(t('plan.anchorSet', { name: anchor.name, n: r.shift.changes.length + (r.shift.events?.length ?? 0) }));
    } catch (e) {
      onFail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800" data-anchor={anchor.key}>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="min-w-40 font-medium">{anchor.name}</span>
        <Input type="date" disabled={busy || anchor.archived} value={date} onChange={(e) => { if (!changed) baseVersion.current = version; setDate(e.target.value); setPreview(null); }} className="w-auto" aria-label={anchor.name} />
        {changed && !preview && (
          <Button variant="secondary" onClick={() => void check()}>
            {t('plan.preview')}
          </Button>
        )}
      </label>
      {preview && (
        <div className="space-y-1 text-sm" data-anchor-preview="">
          {preview.changes.length === 0 && !preview.events?.length && <p className="text-zinc-500">{t('plan.noChanges')}</p>}
          {preview.changes.length > 0 && (
            <ul className="space-y-0.5">
              {preview.changes.slice(0, 8).map((c) => (
                <li key={c.taskId + c.field}>
                  {c.title}: {c.from ? formatDue(c.from) : '–'} → {c.to ? formatDue(c.to) : '–'}
                </li>
              ))}
              {preview.changes.length > 8 && <li className="text-xs text-zinc-500">{t('bp.moreDates', { n: preview.changes.length - 8 })}</li>}
            </ul>
          )}
          {/* ADR 0074: Termine aus der Vorlage wandern mit; von Hand verschobene bleiben */}
          {!!preview.events?.length && (
            <ul className="space-y-0.5" data-anchor-events="">
              {preview.events.map((e) => (
                <li key={e.eventId}>
                  {t('plan.eventShift', { title: e.title, from: e.from ? formatDue(e.from) : '–', to: e.to ? formatDue(e.to) : t('plan.eventDraft') })}
                </li>
              ))}
            </ul>
          )}
          {!!preview.eventsFixed?.length && <p className="text-xs text-zinc-600 dark:text-zinc-400" data-anchor-events-fixed="">{t('plan.eventsFixed', { n: preview.eventsFixed.length, titles: preview.eventsFixed.map((f) => f.title).join(', ') })}</p>}
          {preview.fixed.length > 0 && <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('plan.fixed', { n: preview.fixed.length, titles: preview.fixed.map((f) => f.title).join(', ') })}</p>}
          {preview.past.length > 0 && <p className="text-xs text-amber-800 dark:text-amber-300">{t('plan.pastHint', { n: preview.past.length })}</p>}
          <Button variant="primary" busy={busy} onClick={() => void apply()}>
            {t('plan.apply')}
          </Button>
        </div>
      )}
    </div>
  );
}
