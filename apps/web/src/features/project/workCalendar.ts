import { useMemo } from 'react';
import { DEFAULT_HOLIDAY_REGION, holidayCheck, todayIn } from '@werft/domain';
import { useMe, useProjectSnapshot } from '../../platform/queries.js';
import { today } from '../../i18n/index.js';

/** Today and the holiday calendar of a project's workspace (ADR 0102) – for recurrences and typed dates. */
export function useWorkCalendar(projectId: string) {
  const me = useMe(), snapshot = useProjectSnapshot(projectId, !!projectId);
  const workspace = me.data?.workspaces.find((w) => w.id === snapshot.data?.project.workspaceId);
  const region = workspace?.holidays ?? DEFAULT_HOLIDAY_REGION;
  const isHoliday = useMemo(() => holidayCheck(region), [region]);
  return { today: workspace ? todayIn(workspace.timeZone) : today(), isHoliday };
}
