import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ProjectDto, ProjectSnapshotDto, TransferPreviewDto, TransferResultDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { useProjectCards } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Notice, Select } from '../../ui/ui.js';
import { selection } from './selection.js';
import { listName } from './structureActions.js';

/**
 * ADR 0123 (Nachprüfung 0.111 U02): ausgewählte Aufgaben in ein anderes Projekt verschieben. Erst Ziel (Projekt und
 * Liste), dann Vorschau – was mitgeht, was zugeordnet wird, was entfällt, was hier bleibt –, dann ausdrücklich bestätigen.
 */
const statusChanged = (x: TransferPreviewDto['tasks'][number]) => x.status.from !== x.status.to || x.status.fromCategory !== x.status.toCategory;

export function TransferDialog({ projectId, taskIds, onClose }: { projectId: string; taskIds: string[]; onClose: () => void }) {
  const self = useQuery({ queryKey: ['p', projectId, 'self'], queryFn: () => api.get<ProjectDto>(`/api/projects/${projectId}`) });
  const cards = useProjectCards(self.data?.workspaceId ?? '', false);
  const targets = (cards.data?.items ?? []).filter((p) => p.id !== projectId && !p.template && !p.archived && p.role !== 'guest');
  const [target, setTarget] = useState('');
  const [list, setList] = useState('');
  const [wider, setWider] = useState(false);
  const [loss, setLoss] = useState(false);
  const [opId] = useState(newOpId);
  const [busy, setBusy] = useState(false);
  const snap = useQuery({ queryKey: ['transfer', target, 'snapshot'], queryFn: () => api.get<ProjectSnapshotDto>(`/api/projects/${target}/snapshot`), enabled: !!target });
  const lists = snap.data?.lists ?? [];
  const listId = list || (lists.length === 1 ? lists[0]!.id : '');
  const preview = useQuery({
    queryKey: ['transfer', projectId, target, listId, taskIds.join(',')],
    queryFn: () => api.post<TransferPreviewDto>(`/api/projects/${projectId}/tasks/transfer`, { opId: newOpId(), taskIds, targetProjectId: target, targetListId: listId, dryRun: true }),
    enabled: !!target && !!listId,
    retry: false,
  });
  const p = preview.data;
  const name = targets.find((x) => x.id === target)?.name ?? '';
  async function go() {
    setBusy(true);
    try {
      const r = await api.post<TransferResultDto>(`/api/projects/${projectId}/tasks/transfer`, { opId, taskIds, targetProjectId: target, targetListId: listId, allowWider: wider, allowLoss: loss, expectedPlan: p!.planKey });
      selection.clear();
      toast(t('transfer.done', { n: r.moved, project: name }), { kind: 'success' });
      onClose();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
      // 0.131: hat sich der Plan geändert, die neue Vorschau zeigen und erneut bestätigen lassen
      if (err instanceof ApiError && err.code === 'plan_changed') (setWider(false), setLoss(false), void preview.refetch());
    } finally {
      setBusy(false);
    }
  }
  const line = (label: string, value: string | number) => (
    <li className="flex gap-2">
      <span className="min-w-0 flex-1 text-zinc-600 dark:text-zinc-400">{label}</span>
      <span className="text-right">{value}</span>
    </li>
  );
  return (
    <Sheet open onClose={onClose} title={t('transfer.title', { n: taskIds.length })} wide>
      <div className="space-y-4" data-transfer="">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('transfer.project')}>
            <Select value={target} onChange={(e) => (setTarget(e.target.value), setList(''), setWider(false))} data-transfer-project="">
              <option value="">{t('transfer.pickProject')}</option>
              {targets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          {target && lists.length > 1 && (
            <Field label={t('transfer.list')}>
              <Select value={list} onChange={(e) => setList(e.target.value)} data-transfer-list="">
                <option value="">{t('transfer.pickList')}</option>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {listName(l)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {cards.data && !targets.length && <Notice>{t('transfer.noTargets')}</Notice>}
        {preview.error && <Notice kind="error">{preview.error instanceof ApiError ? preview.error.message : t('error.generic')}</Notice>}
        {p && (
          <div className="space-y-3 text-sm" data-transfer-preview="">
            {p.blocked.length > 0 && (
              <Notice kind="error">
                {t('transfer.blocked')}
                <ul className="mt-1 list-disc pl-4">
                  {p.blocked.map((b) => (
                    <li key={b.id}>
                      {b.title} – {t(`transfer.reason.${b.reason}`)}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            <section>
              <h3 className="font-medium">{t('transfer.carried')}</h3>
              <ul className="space-y-0.5">
                {line(t('transfer.tasks'), p.tasks.length)}
                {p.carried.subtasks > 0 && line(t('transfer.subtasks'), p.carried.subtasks)}
                {p.carried.comments > 0 && line(t('transfer.comments'), p.carried.comments)}
                {p.carried.attachments > 0 && line(t('transfer.attachments'), p.carried.attachments)}
                {p.carried.checklist > 0 && line(t('transfer.checklist'), p.carried.checklist)}
              </ul>
            </section>
            <section>
              <h3 className="font-medium">{t('transfer.mapped')}</h3>
              {!p.labels.kept.length && !p.labels.dropped.length && !p.fields.kept.length && !p.fields.dropped.length && !p.lostValues.length && !p.assignees.dropped.length && !p.dropped.dependencies && !p.dropped.links && !p.dropped.fileLinks && !p.dropped.guestGrants && !p.tasks.some(statusChanged) && <p className="text-zinc-500">{t('transfer.nothingDropped')}</p>}
              <ul className="space-y-0.5">
                {p.labels.kept.length > 0 && line(t('transfer.labelsKept'), p.labels.kept.join(', '))}
                {p.labels.dropped.length > 0 && line(t('transfer.labelsDropped'), p.labels.dropped.join(', '))}
                {p.fields.kept.length > 0 && line(t('transfer.fieldsKept'), p.fields.kept.join(', '))}
                {p.fields.dropped.length > 0 && line(t('transfer.fieldsDropped'), p.fields.dropped.join(', '))}
                {p.assignees.dropped.length > 0 && line(t('transfer.peopleDropped'), p.assignees.dropped.join(', '))}
                {p.dropped.dependencies > 0 && line(t('transfer.depsDropped'), p.dropped.dependencies)}
                {p.dropped.links > 0 && line(t('transfer.linksDropped'), p.dropped.links)}
                {p.dropped.fileLinks > 0 && line(t('transfer.filesDropped'), p.dropped.fileLinks)}
                {p.dropped.guestGrants > 0 && line(t('transfer.grantsDropped'), p.dropped.guestGrants)}
                {/* R05: Bedeutung immer mit anzeigen – gleicher Name heißt nicht gleiche Wirkung */}
                {p.tasks.some(statusChanged) && line(t('transfer.status'), [...new Set(p.tasks.filter(statusChanged).map((x) => `${x.status.from} (${t(`column.cat.${x.status.fromCategory}`)}) → ${x.status.to} (${t(`column.cat.${x.status.toCategory}`)})`))].join(', '))}
              </ul>
              {/* R06: jeder Wert, der nicht mitkommt, einzeln */}
              {p.lostValues.length > 0 && (
                <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40" data-transfer-lost="">
                  <p className="font-medium">{t('transfer.lostTitle', { n: p.lostValues.length })}</p>
                  <ul className="mt-1 list-disc pl-4 text-xs">
                    {p.lostValues.slice(0, 20).map((v, i) => (
                      <li key={i}>{t(`transfer.lost.${v.reason}`, { task: v.task, field: v.field, value: v.value })}</li>
                    ))}
                    {p.lostValues.length > 20 && <li>{t('transfer.lostMore', { n: p.lostValues.length - 20 })}</li>}
                  </ul>
                  <label className="mt-2 flex items-start gap-2">
                    <input type="checkbox" className="mt-0.5 size-5" checked={loss} onChange={(e) => setLoss(e.target.checked)} data-transfer-allow-loss="" />
                    <span>{t('transfer.allowLoss')}</span>
                  </label>
                </div>
              )}
            </section>
            {p.runningTimers.count > 0 && (
              <div data-transfer-timers="">
                <Notice>
                  {t('transfer.timers', { n: p.runningTimers.count })}
                  {p.runningTimers.people?.length ? ` (${p.runningTimers.people.join(', ')})` : ''}
                </Notice>
              </div>
            )}
            {(p.stays.timeEntries > 0 || p.stays.budget > 0) && (
              <section>
                <h3 className="font-medium">{t('transfer.stays')}</h3>
                <ul className="space-y-0.5">
                  {p.stays.timeEntries > 0 && line(t('transfer.time'), p.stays.timeEntries)}
                  {p.stays.budget > 0 && line(t('transfer.budget'), p.stays.budget)}
                </ul>
              </section>
            )}
            <p className="text-xs text-zinc-500">{t('transfer.keys')}</p>
            {p.wider && (
              <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40" data-transfer-wider="">
                <input type="checkbox" className="mt-0.5 size-5" checked={wider} onChange={(e) => setWider(e.target.checked)} />
                <span>{p.newReaders > 0 ? t('transfer.widerPeople', { n: p.newReaders }) : t('transfer.wider')}</span>
              </label>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" busy={busy} disabled={!p || p.blocked.length > 0 || !p.tasks.length || (p.wider && !wider) || (p.lostValues.length > 0 && !loss)} onClick={() => void go()} data-transfer-confirm="">
            {t('transfer.confirm', { n: p?.tasks.length ?? 0 })}
          </Button>
        </div>
        {target && (
          <p className="text-xs text-zinc-500">
            <Link to="/p/$projectId" params={{ projectId: target }} className="underline-offset-2 hover:underline">
              {t('transfer.openTarget', { project: name })}
            </Link>
          </p>
        )}
      </div>
    </Sheet>
  );
}
