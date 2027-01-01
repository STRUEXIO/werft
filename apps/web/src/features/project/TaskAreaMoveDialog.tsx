import { loadedPanels } from '../../platform/loadedPanels.js';
import '../../i18n/deLazy.js';
import { useEffect, useRef, useState } from 'react';
import type { TaskDto, TaskListDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { newUuid } from '../../platform/api.js';
import { queryClient, keys, useProjectSnapshot } from '../../platform/queries.js';
import { useRights } from '../../platform/rights.js';
import { offerUndo } from '../../platform/undo.js';
import { toast } from '../../platform/toast.js';
import { LoadError, ViewSkeleton } from '../../ui/Skeleton.js';
import { TargetPicker } from '../../ui/TargetPicker.js';
import { crossingAreaOk } from '../areas/privateCrossing.js';
import { fresh, moveTask, projectedBase } from './taskActions.js';
import { closeTaskAreaMove, type TaskAreaRequest } from './taskAreaMove.js';
import { areaTree } from '../areas/AreaBar.js';

export function TaskAreaMoveDialog({ request }: { request: TaskAreaRequest }) {
  const { task } = request;
  const snapshot = useProjectSnapshot(task.projectId);
  const rights = useRights();
  const [area, setArea] = useState(request.areaId);
  const started = useRef(false);
  const snap = snapshot.data;
  const sourceArea = snap?.lists.find(list => list.id === task.listId)?.areaId ?? null;
  const lists = snap?.lists.filter(list => list.areaId === area && !list.id.startsWith('tmp-')) ?? [];
  const go = (areaId: string | null, list?: TaskListDto) => {
    closeTaskAreaMove();
    void (async () => {
      const current = projectedBase(task);
      const latest = queryClient.getQueryData<typeof snap>(keys.snapshot(task.projectId));
      const currentArea = latest?.lists.find(item => item.id === current.listId)?.areaId ?? null;
      if (currentArea === areaId || !(await crossingAreaOk(task.projectId, [current.listId], areaId))) return;
      const id = list?.id ?? newUuid();
      const created = list ? undefined : { areaId, name: t('list.default') };
      const result = await moveTask(current, id, null, null, null, created) as TaskDto | undefined;
      if (!result) return;
      offerUndo(t('taskArea.moved', { title: current.title, area: areaId ? latest?.areas.find(item => item.id === areaId)?.name ?? '' : t('areas.general') }), [{ done: Promise.resolve(result), revert: async () => {
        const now = await fresh(current);
        if (now.listId !== result.listId || now.sectionId !== result.sectionId || now.statusId !== result.statusId) return t('undo.movedMeanwhile', { title: now.title });
        const back = await moveTask(now, current.listId, null, null, current.sectionId, undefined, current.statusId);
        return back ? null : t('taskArea.undoFailed');
      } }]);
    })().catch(error => toast(error instanceof Error ? error.message : t('task.failed'), { kind: 'error' }));
  };
  useEffect(() => {
    if (!snap || started.current || area === undefined) return;
    if (area === sourceArea) { closeTaskAreaMove(); return; }
    if (lists.length > 1 || (!lists.length && !rights.manage)) return;
    started.current = true;
    go(area, lists[0]);
  }, [snap, area, sourceArea, lists, rights.manage]);
  if (snapshot.isError) return <LoadError onRetry={() => void snapshot.refetch()} />;
  if (!snap) return <ViewSkeleton kind="list" />;
  if (area === undefined) return <TargetPicker key="areas" title={t('taskArea.title', { title: task.title })} options={[
    { id: 'general', label: t('areas.general'), current: sourceArea === null, blocked: !rights.manage && !snap.lists.some(list => list.areaId === null) ? t('taskArea.noListPermission') : undefined },
    ...areaTree(snap.areas).map(({ area, depth }) => ({ id: area.id, label: area.name, depth, current: sourceArea === area.id, blocked: !rights.manage && !snap.lists.some(list => list.areaId === area.id) ? t('taskArea.noListPermission') : undefined })),
  ]} closeOnPick={false} onPick={id => { started.current = false; setArea(id === 'general' ? null : id); }} onClose={closeTaskAreaMove} />;
  return <TargetPicker key={`lists:${area}`} title={t('taskArea.chooseList')} options={lists.map(list => ({ id: list.id, label: list.name ?? t('list.default') }))} onPick={id => go(area, lists.find(list => list.id === id))} onClose={closeTaskAreaMove} />;
}

loadedPanels.add('TaskAreaMoveDialog');
