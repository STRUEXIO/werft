import '../../i18n/deLazy.js';
import { useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { LandPlot, Plus } from 'lucide-react';
import type { AreaDto, PlanDto, PlanElement, ProjectEventDto, ProjectSnapshotDto } from '@werft/contracts';
import { PLAN_PRESETS, planTotals, presetElements, type PlanPreset, type PresetWords } from '@werft/domain';
import { formatDate, t, type MessageKey } from '../../i18n/index.js';
import { api, ApiError, newOpId, newUuid } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { Sheet } from '../../ui/Sheet.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { EmptyState } from '../../ui/Tool.js';
import { Button, Field, Input } from '../../ui/ui.js';
import { AreaOriginChip } from '../areas/areaOrigin.js';
import { areaMatcher, newAreaId, type AreaFilter } from '../areas/areaActions.js';
import { PlanCanvas } from './PlanCanvas.js';
import { PlanEditor } from './PlanEditor.js';

/**
 * ADR 0357: Pläne – Sitz-, Raum- und Lagepläne. Die Liste zeigt jeden Plan als kleine Vorschau; ein Plan öffnet im
 * Editor (?plan=…). Klein starten: ein neuer Plan beginnt leer oder mit einer einfachen Aufstellung.
 */
const key = (pid: string) => ['p', pid, 'plans'] as const;
type Preset = PlanPreset;
const PRESETS: readonly Preset[] = PLAN_PRESETS;
const words = (): PresetWords => ({ table: (n) => t('plans.tableN', { n }), row: (n) => t('plans.rowN', { n }), stand: (n) => t('plans.standN', { n }), stage: t('plans.stageLabel'), headTable: t('plans.headTable'), entrance: t('plans.entrance') });
const localId = () => Math.random().toString(36).slice(2, 10);
/** einfache Aufstellungen auf 1200 × 800 – dieselben wie in Vorlagen */
function presetOf(p: Preset): PlanElement[] {
  return presetElements(p, words(), localId);
}

export function PlansView({ snapshot, areas, areaFilter, planId }: { snapshot: ProjectSnapshotDto; areas: AreaDto[]; areaFilter?: AreaFilter; planId?: string }) {
  const pid = snapshot.project.id;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: key(pid), queryFn: () => api.get<{ items: PlanDto[]; canDraw: boolean }>(`/api/projects/${pid}/plans`) });
  const ev = useQuery({ queryKey: ['p', pid, 'events', 'list'], queryFn: () => api.get<{ items: ProjectEventDto[] }>(`/api/projects/${pid}/events`), enabled: snapshot.project.tools.includes('events'), retry: false, staleTime: 60_000 });
  const events = useMemo(() => (ev.data?.items ?? []).filter((e) => e.state !== 'cancelled').sort((a, b) => (a.startDay ?? '').localeCompare(b.startDay ?? '')), [ev.data]);
  const [creating, setCreating] = useState(false);
  const match = areaMatcher(areas, areaFilter ?? 'alle');
  const open = (id?: string) => void navigate({ to: '/p/$projectId/plaene', params: { projectId: pid }, search: id ? { plan: id } : {} });
  if (!q.data) return q.error ? <LoadError onRetry={() => void q.refetch()} /> : <ViewSkeleton kind="cards" />;
  const current = planId ? q.data.items.find((p) => p.id === planId) : undefined;
  if (current) return <PlanEditor key={current.id} project={snapshot.project} plan={current} canDraw={q.data.canDraw} events={events} onBack={() => open()} />;
  const items = q.data.items.filter((p) => match(p.areaId));
  const newButton = q.data.canDraw && (
    <Button variant="primary" onClick={() => setCreating(true)} data-plan-new="">
      <Plus className="size-4" aria-hidden /> {t('plans.new')}
    </Button>
  );
  const eventOf = (id: string | null) => (id ? events.find((e) => e.id === id) : undefined);
  return (
    <div className="space-y-4" data-plans="">
      {items.length === 0 ? (
        <EmptyState data-plans-empty="" action={newButton || undefined}>
          <LandPlot className="mx-auto mb-2 size-5" aria-hidden />
          <span className="block font-medium text-zinc-900 dark:text-zinc-100">{t('plans.empty')}</span>
          <span className="mt-1 block">{t('plans.intro')}</span>
        </EmptyState>
      ) : (
        <section className="space-y-3">
          <div className="tool-section-head">
            <h2 className="flex flex-1 items-center gap-2 text-base font-semibold">
              <LandPlot className="size-4" aria-hidden /> {t('tools.plans')}
            </h2>
            {newButton}
          </div>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" data-plans-list="">
            {items.map((p) => {
              const tt = planTotals(p.elements);
              const e = eventOf(p.eventId);
              return (
                <li key={p.id} className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm transition hover:shadow-md dark:border-zinc-800 dark:bg-zinc-950">
                  <button type="button" onClick={() => open(p.id)} className="block w-full text-left" data-plan={p.title}>
                    <span className="block aspect-[3/2] overflow-hidden border-b border-zinc-100 bg-zinc-50 dark:border-zinc-800">
                      <PlanCanvas plan={p} thumb title={p.title} className="h-full w-full" />
                    </span>
                    <span className="block space-y-1 p-3">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-semibold">{p.title}</span>
                        <AreaOriginChip static areaId={p.areaId} className="max-w-32" />
                      </span>
                      <span className="block truncate text-xs text-zinc-500">
                        {[e ? [e.title, e.startDay ? formatDate(e.startDay) : ''].filter(Boolean).join(' · ') : '', tt.tables ? t(tt.tables === 1 ? 'plans.tables1' : 'plans.tables', { n: tt.tables }) : '', tt.seats ? t(tt.seats === 1 ? 'plans.seats1' : 'plans.seats', { n: tt.seats }) : ''].filter(Boolean).join(' · ') || t('plans.noElements')}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {creating && <NewPlan pid={pid} areaId={newAreaId(areaFilter ?? 'alle')} onClose={() => setCreating(false)} onCreated={(id) => (setCreating(false), open(id))} />}
    </div>
  );
}

function NewPlan({ pid, areaId, onClose, onCreated }: { pid: string; areaId: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState<Preset>('empty');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const d = await api.post<PlanDto>(`/api/projects/${pid}/plans`, { opId: newOpId(), id: newUuid(), title: title.trim() || t(`plans.preset.${preset}` as MessageKey), elements: presetOf(preset), ...(areaId ? { areaId } : {}) });
      queryClient.setQueryData<{ items: PlanDto[]; canDraw: boolean }>(key(pid), (x) => (x ? { ...x, items: [...x.items, d] } : x));
      onCreated(d.id);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t('error.generic'), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open onClose={onClose} title={t('plans.new')}>
      <form className="space-y-4" onSubmit={(e) => void submit(e)} data-plan-create="">
        <Field label={t('plans.title')}>
          <Input autoFocus value={title} maxLength={200} placeholder={t('plans.titleHint')} onChange={(e) => setTitle(e.target.value)} data-plan-new-title="" />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('plans.start')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {PRESETS.map((p) => (
              <label key={p} className={`cursor-pointer overflow-hidden rounded-xl border-2 ${preset === p ? 'border-[var(--color-accent)]' : 'border-zinc-200 dark:border-zinc-800'}`} data-plan-preset={p}>
                <input type="radio" name="preset" className="sr-only" checked={preset === p} onChange={() => setPreset(p)} />
                <span className="block aspect-[3/2] border-b border-zinc-100 dark:border-zinc-800">
                  <PlanCanvas plan={{ width: 1200, height: 800, grid: true, elements: presetOf(p), backgroundUrl: null }} className="h-full w-full" />
                </span>
                <span className="block p-2 text-sm">{t(`plans.preset.${p}` as MessageKey)}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-zinc-500">{t('plans.startHint')}</p>
        </fieldset>
        <Button type="submit" variant="primary" busy={busy} data-plan-create-submit="">
          {t('plans.create')}
        </Button>
      </form>
    </Sheet>
  );
}
