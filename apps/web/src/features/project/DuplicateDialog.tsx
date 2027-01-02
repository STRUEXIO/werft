import '../../i18n/deLazy.js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { DuplicateInclude, ProjectDto } from '@werft/contracts';
import { nextEditionName } from '@werft/domain';
import { formatDate, t } from '../../i18n/index.js';
import { api, newOpId } from '../../platform/api.js';
import { keys, queryClient, useDuplicateInfo } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { Button, Field, Input, Notice } from '../../ui/ui.js';

const DEFAULTS: DuplicateInclude = { tasks: true, done: 'reopen', checklists: true, assignees: false, members: false, areas: true, files: true, pages: true, structure: true };

/**
 * Duplicate project or create it from a template (P17, ADR 0020): Select what comes along and a new start date
 * by which all dates are moved evenly.
 */
export function DuplicateDialog({
  open,
  onClose,
  projectId,
  workspaceId,
  name,
  template,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  workspaceId: string;
  name: string;
  /** from the lobby "Use": propose name without "(copy)" */
  template?: boolean;
}) {
  const info = useDuplicateInfo(projectId, open);
  const navigate = useNavigate();
  const [newName, setNewName] = useState('');
  const [inc, setInc] = useState<DuplicateInclude>(DEFAULTS);
  const [shift, setShift] = useState(false);
  const [start, setStart] = useState('');
  const [asTemplate, setAsTemplate] = useState(false);
  const [series, setSeries] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNewName(template ? name : t('dup.copyName', { name }));
    setInc(DEFAULTS);
    setShift(false);
    setStart('');
    setAsTemplate(false);
    setSeries(false);
    setSeriesSeen(false);
    setError(null);
    setBusy(false);
  }, [open, name, template]);

  const d = info.data;
  // ADR 0093: Source already preselected in a series → “next issue”, name counts high
  const [seriesSeen, setSeriesSeen] = useState(false);
  useEffect(() => {
    if (!open || !d || seriesSeen || template) return;
    setSeriesSeen(true);
    if (d.inSeries) {
      setSeries(true);
      setNewName(nextEditionName(name, d.nextEdition));
    }
  }, [open, d, seriesSeen, template, name]);
  function toggleSeries(v: boolean) {
    setSeries(v);
    if (!d) return;
    const suggested = nextEditionName(name, d.nextEdition);
    if (v && newName === t('dup.copyName', { name })) setNewName(suggested);
    if (!v && newName === suggested) setNewName(t('dup.copyName', { name }));
  }
  const anchor = d?.anchor ?? null;
  const set = <K extends keyof DuplicateInclude>(k: K, v: DuplicateInclude[K]) => setInc((x) => ({ ...x, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const include = { ...inc, members: !!d?.member && inc.members, assignees: !!d?.member && inc.members && inc.assignees };
      const p = await api.post<ProjectDto>(`/api/projects/${projectId}/duplicate`, {
        opId: newOpId(),
        name: newName.trim(),
        template: asTemplate,
        series: series && !template,
        include,
        shiftTo: shift && start && anchor && inc.tasks ? start : null,
      });
      void queryClient.invalidateQueries({ queryKey: keys.projectCards(workspaceId) });
      toast(t('dup.created', { name: p.name }));
      onClose();
      await navigate({ to: '/p/$projectId', params: { projectId: p.id } });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={template ? t('dup.fromTemplate', { name }) : t('dup.title')}>
      <form onSubmit={submit} className="space-y-6">
        <Field label={t('dup.name')}>
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={120} required />
        </Field>
        {!d ? (
          <p className="text-sm text-zinc-500">{info.isError ? t('error.generic') : t('common.loading')}</p>
        ) : (
          <>
            <fieldset className="space-y-1">
              <legend className="mb-1 text-sm font-medium">{t('dup.what')}</legend>
              <p className="mb-2 text-xs text-zinc-500">{t('dup.structure')}</p>
              <Check checked={inc.tasks} onChange={(v) => set('tasks', v)}>
                {t('dup.tasks', { n: d.counts.tasks })}
              </Check>
              {inc.tasks && (
                <div className="ml-8 space-y-1">
                  <Check checked={inc.checklists} onChange={(v) => set('checklists', v)}>
                    {t('dup.checklists')}
                  </Check>
                  {d.counts.done > 0 && (
                    <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1">
                      <span>{t('dup.done', { n: d.counts.done })}:</span>
                      {(['reopen', 'skip'] as const).map((x) => (
                        <label key={x} className="flex items-center gap-2">
                          <input type="radio" name="done" checked={inc.done === x} onChange={() => set('done', x)} className="size-4 accent-[var(--color-accent)]" />
                          {t(`dup.${x}`)}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {d.counts.areas > 0 && (
                <Check checked={inc.areas} onChange={(v) => set('areas', v)}>
                  {t('dup.areas', { n: d.counts.areas })}
                </Check>
              )}
              {d.counts.files + d.counts.folders > 0 && (
                <Check checked={inc.files} onChange={(v) => set('files', v)}>
                  {t('dup.files', { n: d.counts.files })}
                </Check>
              )}
              {d.counts.omittedCloudLinks > 0 && (
                <p className="text-sm text-zinc-600 dark:text-zinc-300" data-omitted-cloud-links>
                  {t('dup.omittedCloudLinks', { n: d.counts.omittedCloudLinks })}
                </p>
              )}
              {d.counts.pages > 0 && (
                <Check checked={inc.pages} onChange={(v) => set('pages', v)}>
                  {t('dup.pages', { n: d.counts.pages })}
                </Check>
              )}
              {d.counts.budgetLines + d.counts.resources + d.counts.goals + d.counts.risks > 0 && (
                <Check checked={inc.structure} onChange={(v) => set('structure', v)}>
                  {t('dup.w6', {
                    what: [
                      d.counts.budgetLines ? t('dup.w6.budget', { n: d.counts.budgetLines }) : null,
                      d.counts.resources ? t('dup.w6.resources', { n: d.counts.resources }) : null,
                      d.counts.goals ? t('dup.w6.goals', { n: d.counts.goals }) : null,
                      d.counts.risks ? t('dup.w6.risks', { n: d.counts.risks }) : null,
                    ]
                      .filter(Boolean)
                      .join(', '),
                  })}
                </Check>
              )}
              {d.member && d.counts.members > 1 && (
                <>
                  <Check checked={inc.members} onChange={(v) => set('members', v)}>
                    {t('dup.members', { n: d.counts.members })}
                  </Check>
                  {inc.members && inc.tasks && (
                    <div className="ml-8">
                      <Check checked={inc.assignees} onChange={(v) => set('assignees', v)}>
                        {t('dup.assignees')}
                      </Check>
                    </div>
                  )}
                </>
              )}
              <p className="pt-1 text-xs text-zinc-500">{t('dup.never')}</p>
              {!d.member && <p className="text-xs text-zinc-500">{t('dup.notMember')}</p>}
            </fieldset>
            {inc.tasks && (
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-medium">{t('dup.shift')}</legend>
                {!anchor ? (
                  <p className="text-xs text-zinc-500">{t('dup.noDates')}</p>
                ) : (
                  <>
                    <Check checked={shift} onChange={setShift}>
                      {t('dup.shiftStart')}
                    </Check>
                    {shift && (
                      <Input type="date" aria-label={t('dup.shiftStart')} value={start} onChange={(e) => setStart(e.target.value)} className="ml-8 max-w-48" required />
                    )}
                    <p className="text-xs text-zinc-500">{t('dup.shiftHint', { date: formatDate(`${anchor}T12:00:00`) })}</p>
                  </>
                )}
              </fieldset>
            )}
            {!template && (
              <div data-dup-series="">
                <Check checked={series} onChange={toggleSeries}>
                  {t('dup.series', { n: d.nextEdition })}
                </Check>
                <p className="ml-8 text-xs text-zinc-500">{t('dup.seriesHint')}</p>
              </div>
            )}
            <Check checked={asTemplate} onChange={setAsTemplate}>
              {t('dup.asTemplate')}
            </Check>
          </>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!d || !newName.trim() || (shift && !start)}>
            {t('dup.submit')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex min-h-10 items-center gap-3">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
      <span>{children}</span>
    </label>
  );
}
