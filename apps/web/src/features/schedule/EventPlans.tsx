import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ClipboardList, ListOrdered, Plus } from 'lucide-react';
import type { MaterialListDto, ProjectDto, ProjectEventDto, RunSheetDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { api, ApiError, newOpId } from '../../platform/api.js';
import { queryClient } from '../../platform/queries.js';
import { toast } from '../../platform/toast.js';
import { DetailSection } from '../../ui/DetailSection.js';
import { Button } from '../../ui/ui.js';

/**
 * ADR 0352: Schedule and list of materials on the event – what goes with jumping there; new creation takes over
 * the date, time and program points of the event.
 */
export function EventPlans({ project, event: e, canWrite, navId }: { project: ProjectDto; event: ProjectEventDto; canWrite: boolean; navId: string }) {
  const pid = project.id;
  const navigate = useNavigate();
  const withResources = project.tools.includes('resources');
  const sheets = useQuery({ queryKey: ['p', pid, 'runsheets'], queryFn: () => api.get<{ items: RunSheetDto[] }>(`/api/projects/${pid}/runsheets`), retry: false });
  const lists = useQuery({ queryKey: ['p', pid, 'resources', 'materials'], queryFn: () => api.get<{ items: MaterialListDto[] }>(`/api/projects/${pid}/materials`), retry: false, enabled: withResources });
  const mine = (sheets.data?.items ?? []).filter((s) => s.eventId === e.id);
  const mats = (lists.data?.items ?? []).filter((m) => m.eventId === e.id);
  const canMaterial = withResources && !lists.isError;
  if (!canWrite && !mine.length && !mats.length) return null;
  const fail = (x: unknown) => toast(x instanceof ApiError ? x.message : t('error.generic'), { kind: 'error' });
  const newSheet = async () => {
    try {
      const day = e.startDay ?? new Date().toISOString().slice(0, 10);
      const { rowsFromEvents } = await import('./RunSheets.js');
      const rows = e.startDay ? rowsFromEvents([e], day) : [];
      const d = await api.post<RunSheetDto>(`/api/projects/${pid}/runsheets`, { opId: newOpId(), title: e.title, day, start: e.startTime ?? '09:00', eventId: e.id, rows, ...(e.areaId ? { areaId: e.areaId } : {}) });
      queryClient.setQueryData<{ items: RunSheetDto[] }>(['p', pid, 'runsheets'], (x) => ({ items: [...(x?.items ?? []), d] }));
      void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { ablauf: d.id } });
    } catch (x) {
      fail(x);
    }
  };
  const newList = async () => {
    try {
      const d = await api.post<MaterialListDto>(`/api/projects/${pid}/materials`, { opId: newOpId(), title: e.title, eventId: e.id, outDay: e.startDay, backDay: e.endDay ?? e.startDay, ...(e.areaId ? { areaId: e.areaId } : {}) });
      queryClient.setQueryData<{ items: MaterialListDto[] }>(['p', pid, 'resources', 'materials'], (x) => ({ items: [...(x?.items ?? []), d] }));
      void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: pid }, search: { material: d.id } });
    } catch (x) {
      fail(x);
    }
  };
  // Start small: without a plan only a quiet line – the section appears as soon as there is something
  if (!mine.length && !mats.length) {
    if (!canWrite || e.state === 'cancelled') return null;
    return (
      <p className="flex flex-wrap items-center gap-x-1 text-sm text-zinc-500" data-event-plans-empty="">
        {t('events.plansMore')}
        <button type="button" className="min-h-11 rounded-lg px-2 font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800" onClick={() => void newSheet()} data-event-new-sheet="">
          {t('events.newSheetShort')}
        </button>
        {canMaterial && (
          <button type="button" className="min-h-11 rounded-lg px-2 font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800" onClick={() => void newList()} data-event-new-material="">
            {t('events.newMaterialShort')}
          </button>
        )}
      </p>
    );
  }
  return (
    <DetailSection id={`${navId}-sec-plans`} title={t('events.plans')} icon={ListOrdered} count={mine.length + mats.length} data-event-plans="" data-detail-section="plaene">
      {mine.length + mats.length > 0 && (
        <ul className="text-sm">
          {mine.map((s) => (
            <li key={s.id}>
              <button type="button" className="flex min-h-10 items-center gap-2 text-left hover:underline" onClick={() => void navigate({ to: '/p/$projectId/termine', params: { projectId: pid }, search: { ablauf: s.id } })} data-event-plan-sheet={s.title}>
                <ListOrdered className="size-4 shrink-0 text-zinc-500" aria-hidden />
                {t('events.planSheet', { title: s.title })}
                {s.guests && s.guests.persons > 0 && <span className="text-zinc-500">· {t(s.guests.persons === 1 ? 'rs.guest1' : 'rs.guests', { n: s.guests.persons })}</span>}
              </button>
            </li>
          ))}
          {mats.map((m) => (
            <li key={m.id}>
              <button type="button" className="flex min-h-10 items-center gap-2 text-left hover:underline" onClick={() => void navigate({ to: '/p/$projectId/einsaetze', params: { projectId: pid }, search: { material: m.id } })} data-event-plan-material={m.title}>
                <ClipboardList className="size-4 shrink-0 text-zinc-500" aria-hidden />
                {t('events.planMaterial', { title: m.title, n: m.rows.length })}
              </button>
            </li>
          ))}
        </ul>
      )}
      {canWrite && e.state !== 'cancelled' && (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => void newSheet()} data-event-new-sheet="">
            <Plus className="size-4" aria-hidden /> {t('events.newSheet')}
          </Button>
          {canMaterial && (
            <Button variant="ghost" onClick={() => void newList()} data-event-new-material="">
              <Plus className="size-4" aria-hidden /> {t('events.newMaterial')}
            </Button>
          )}
        </div>
      )}
    </DetailSection>
  );
}
