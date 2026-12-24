import { useRef, useState } from 'react';
import type { AreaDto, TaskListDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { newUuid } from '../../platform/api.js';
import { createList, listName } from './structureActions.js';
import { AddTaskInput } from './TaskList.js';

/**
 * Empty area without list (Audit F04): Every task view has a direct next step, the first task creates a list in
 * the selected area (name = area) – no one has to guess the data model.
 */
type Props = { projectId: string; areaId: string | null; areas: AreaDto[]; allLists: TaskListDto[]; canCreate: boolean };

export function FirstTask(props: Props) {
  // A new area needs its own pending list ID and creation guard, even before an acknowledgement arrives.
  return <FirstTaskInArea key={`${props.projectId}:${props.areaId ?? ''}`} {...props} />;
}

function FirstTaskInArea(props: Props) {
  // One fixed ID per display: List and tasks end up together even if several lines are inserted
  const [listId] = useState(newUuid);
  const created = useRef(false);
  const area = props.areas.find((a) => a.id === props.areaId);
  const name = area?.name ?? listName({ name: null });
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-zinc-300 p-4 dark:border-zinc-700">
      <p className="text-sm text-zinc-600 dark:text-zinc-300">{props.canCreate ? t('areas.firstTask') : t('areas.noLists')}</p>
      {props.canCreate && (
        <AddTaskInput
          projectId={props.projectId}
          listId={listId}
          autoFocus
          placeholder={t('areas.firstTaskPlaceholder')}
          draftKey={`first.${props.projectId}.${props.areaId ?? 'allgemein'}`}
          ensureList={() => {
            if (created.current) return;
            created.current = true;
            void createList(props.projectId, name, props.allLists, props.areaId, listId);
          }}
        />
      )}
    </div>
  );
}
