import '../../i18n/deLazy.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { PageDto, PageTransferPreviewDto, PageTransferResultDto, ProjectDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { useProjectCards } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Notice, Select } from '../../ui/ui.js';

/**
 * ADR 0141 (Briefing Paket F, Teil 3): Seite mit Unterseiten in ein anderes Projekt verschieben. Erst Ziel (Projekt und
 * optional Ober-Seite), dann Vorschau – was mitgeht, was nicht mehr funktioniert –, dann ausdrücklich bestätigen.
 */
export function PageTransferSheet({ projectId, page, onClose }: { projectId: string; page: PageDto; onClose: () => void }) {
  const navigate = useNavigate();
  const self = useQuery({ queryKey: ['p', projectId, 'self'], queryFn: () => api.get<ProjectDto>(`/api/projects/${projectId}`) });
  const cards = useProjectCards(self.data?.workspaceId ?? '', false);
  const targets = (cards.data?.items ?? []).filter((p) => p.id !== projectId && !p.template && !p.archived && p.role !== 'guest');
  const [target, setTarget] = useState('');
  const [parent, setParent] = useState('');
  const [wider, setWider] = useState(false);
  const [loss, setLoss] = useState(false);
  const [opId] = useState(newOpId);
  const [busy, setBusy] = useState(false);
  const tPages = useQuery({ queryKey: ['transfer', target, 'pages'], queryFn: () => api.get<{ items: PageDto[] }>(`/api/projects/${target}/pages`), enabled: !!target, retry: false });
  const preview = useQuery({
    queryKey: ['transfer', 'pages', page.id, target, parent],
    queryFn: () => api.post<PageTransferPreviewDto>(`/api/pages/${page.id}/transfer`, { opId: newOpId(), targetProjectId: target, targetParentId: parent || null, dryRun: true }),
    enabled: !!target,
    retry: false,
    staleTime: 0,
  });
  const p = preview.data;
  const name = targets.find((x) => x.id === target)?.name ?? '';
  const lossy = !!p?.confirmLoss;
  async function go() {
    setBusy(true);
    try {
      const r = await api.post<PageTransferResultDto>(`/api/pages/${page.id}/transfer`, { opId, targetProjectId: target, targetParentId: parent || null, allowWider: wider, allowLoss: loss, expectedPlan: p!.planKey });
      toast(t('pageTransfer.done', { n: r.moved, project: name }), { kind: 'success' });
      onClose();
      void navigate({ to: '/p/$projectId/notizen', params: { projectId: target }, search: { seite: r.rootId } });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
      if (err instanceof ApiError && err.code === 'plan_changed') (setWider(false), setLoss(false), void preview.refetch());
    } finally {
      setBusy(false);
    }
  }
  const line = (label: string, value: string | number, key?: string) => (
    <li className="flex gap-2" data-page-lost={key}>
      <span className="min-w-0 flex-1 text-zinc-600 dark:text-zinc-400">{label}</span>
      <span className="min-w-0 text-right">{value}</span>
    </li>
  );
  return (
    <Sheet open onClose={onClose} title={t('pageTransfer.title', { title: page.title })}>
      <div className="space-y-4" data-page-transfer="">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('transfer.project')}>
            <Select value={target} onChange={(e) => (setTarget(e.target.value), setParent(''), setWider(false), setLoss(false))} data-page-transfer-project="">
              <option value="">{t('transfer.pickProject')}</option>
              {targets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          {target && (tPages.data?.items.length ?? 0) > 0 && (
            <Field label={t('pageTransfer.parent')}>
              <Select value={parent} onChange={(e) => (setParent(e.target.value), setWider(false))} data-page-transfer-parent="">
                <option value="">{t('pageTransfer.top')}</option>
                {tPages.data!.items.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {cards.data && !targets.length && <Notice>{t('transfer.noTargets')}</Notice>}
        {preview.error && <Notice kind="error">{preview.error instanceof ApiError ? preview.error.message : t('error.generic')}</Notice>}
        {p && (
          <div className="space-y-3 text-sm" data-page-transfer-preview="">
            {p.blocked.length > 0 && (
              <Notice kind="error">
                {t('pageTransfer.blocked')}
                <ul className="mt-1 list-disc pl-4">
                  {p.blocked.map((b) => (
                    <li key={b.id}>{b.reason === 'approval' ? t('pageTransfer.reason.approval', { title: b.title }) : t('pageTransfer.reason.hidden')}</li>
                  ))}
                </ul>
              </Notice>
            )}
            <section>
              <h3 className="font-medium">{t('transfer.carried')}</h3>
              <ul className="max-h-40 overflow-auto rounded-lg border border-zinc-200 p-2 dark:border-zinc-800" data-page-transfer-tree="">
                {p.pages.map((x) => (
                  <li key={x.id} style={{ paddingLeft: x.depth * 16 }} className="truncate">
                    {x.title}
                  </li>
                ))}
              </ul>
              <ul className="mt-1 space-y-0.5">
                {p.carried.images > 0 && line(t('pageTransfer.images'), p.carried.images)}
                {p.carried.comments > 0 && line(t('pageTransfer.comments'), p.carried.comments)}
                {p.carried.versions > 0 && line(t('pageTransfer.versions'), p.carried.versions)}
              </ul>
            </section>
            <section>
              <h3 className="font-medium">{t('pageTransfer.lostTitle')}</h3>
              {!lossy ? (
                <p className="text-zinc-500">{t('transfer.nothingDropped')}</p>
              ) : (
                <ul className="space-y-0.5">
                  {p.lost.pageLinksOut.length > 0 && line(t('pageTransfer.linksOut'), p.lost.pageLinksOut.join(', '), 'out')}
                  {p.lost.pageLinksIn > 0 && line(t('pageTransfer.linksIn'), p.lost.pageLinksIn, 'in')}
                  {p.lost.embeds > 0 && line(t('pageTransfer.embeds'), p.lost.embeds, 'embeds')}
                  {p.lost.contentLinks > 0 && line(t('pageTransfer.contentLinks'), p.lost.contentLinks, 'content')}
                  {p.lost.shares > 0 && line(t('pageTransfer.shares'), p.lost.shares, 'shares')}
                  {p.lost.reviewers.length > 0 && line(t('pageTransfer.reviewers'), p.lost.reviewers.join(', '), 'reviewers')}
                  {p.home && line(t('pageTransfer.home'), '✓', 'home')}
                  {p.lost.relations > 0 && line(t('pageTransfer.relations'), p.lost.relations, 'relations')}
                  {p.lost.pins > 0 && line(t('pageTransfer.pins'), p.lost.pins, 'pins')}
                  {p.lost.talkRefs > 0 && line(t('pageTransfer.talkRefs'), p.lost.talkRefs, 'talk')}
                </ul>
              )}
              {lossy && (
                <label className="mt-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40">
                  <input type="checkbox" className="mt-0.5 size-5" checked={loss} onChange={(e) => setLoss(e.target.checked)} data-page-transfer-allow-loss="" />
                  <span>{t('pageTransfer.allowLoss')}</span>
                </label>
              )}
            </section>
            <p className="text-xs text-zinc-500">{t('pageTransfer.keeps')}</p>
            {p.wider && (
              <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-800 dark:bg-amber-950/40" data-page-transfer-wider="">
                <input type="checkbox" className="mt-0.5 size-5" checked={wider} onChange={(e) => setWider(e.target.checked)} />
                <span>{t('pageTransfer.wider', { n: p.newReaders })}</span>
              </label>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" busy={busy} disabled={!p || p.blocked.length > 0 || (p.wider && !wider) || (lossy && !loss)} onClick={() => void go()} data-page-transfer-confirm="">
            {t('pageTransfer.confirm', { n: p?.pages.length ?? 0 })}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
