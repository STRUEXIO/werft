import '../../i18n/deLazy.js';
import type { TaskDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { toast } from '../../platform/toast.js';
import { useRights } from '../../platform/rights.js';
import { MenuGroups, MenuItem } from '../../ui/Menu.js';
import { openNextStep } from './nextStep.js';
import { overviewEnabled, setTaskPinned } from './projectActions.js';
import { selection } from './selection.js';
import { archiveTask } from './taskActions.js';
import { openTaskAreaMove } from './taskAreaMove.js';
import { useTaskAreaDropEnabled } from '../areas/TaskAreaDrop.js';
import type { RowProps } from './TaskList.js';
import { loadedPanels, type PanelName } from '../../platform/loadedPanels.js';

function panel(name: PanelName, load: () => Promise<unknown>, open: () => void) {
  return () => {
    if (navigator.onLine || loadedPanels.has(name)) return open();
    // Only a controlling worker can serve a cold panel from Werft's offline cache.
    if (!navigator.serviceWorker?.controller) {
      toast(t('task.panelOffline'));
      return;
    }
    void load().then(open, () => toast(t('task.panelOffline')));
  };
}
const picker = () => import('./PickerPanels.js');
const meta = () => import('./MetaPopovers.js');

/**
 * 0.150/0.151 (ADR 0152): Contents of the task menu in the list – order according to the menu matrix (1
 * Open/Edit · 2 Organize · 3 Collaborate · 5 Remove).
 */
export function TaskRowMenuItems({ task, p, onMove, onPin }: { task: TaskDto; p: Omit<RowProps, 'tabbable'>; onMove: () => void; onPin: () => void }) {
  const rights = useRights();
  const areasEnabled = useTaskAreaDropEnabled();
  const { actions } = p;

              const { index, count } = actions.position(task);
              const canMoveElsewhere = !p.fixedOrder && rights.edit && (p.lists.some((l) => l.id !== p.currentList.id && !l.id.startsWith('tmp-')) || actions.sections().length > 0);
              // 0.150 (ADR 0152): 1 Open/Edit · 2 Organize · 3 Collaborate · 5 Remove
              return (
                <MenuGroups
                  groups={[
                    {
                      key: 'open',
                      items: (
                        <>
                          <MenuItem onSelect={panel('TaskDetail', () => import('./TaskDetail.js'), () => actions.open(task.id))}>{t('task.open')}</MenuItem>
                          {rights.edit && <MenuItem onSelect={() => setTimeout(() => actions.edit(task.id), 0)}>{t('task.edit')}</MenuItem>}
                          {rights.edit && <MenuItem onSelect={panel('PickerPanels', picker, () => setTimeout(() => actions.picker(task.id, 'due'), 0))}>{t('due.set')}</MenuItem>}
                          {rights.edit && <MenuItem onSelect={panel('PickerPanels', picker, () => setTimeout(() => actions.picker(task.id, 'people'), 0))}>{t('people.set')}</MenuItem>}
                          {p.labels && rights.edit && <MenuItem onSelect={panel('PickerPanels', picker, () => setTimeout(() => actions.picker(task.id, 'priority'), 0))}>{t('priority.set')}</MenuItem>}
                          {p.labels && rights.edit && <MenuItem onSelect={panel('PickerPanels', picker, () => setTimeout(() => actions.picker(task.id, 'labels'), 0))}>{t('labels.set')}</MenuItem>}
                          {/* Approval 0.49 F04: first subtask/checklist directly from the line */}
                          {rights.edit && !task.parentId && <MenuItem onSelect={panel('MetaPopovers', meta, () => setTimeout(() => actions.picker(task.id, 'subtasks'), 0))}>{t('task.addSubtaskShort')}</MenuItem>}
                          {rights.edit && !task.parentId && <MenuItem onSelect={panel('MetaPopovers', meta, () => setTimeout(() => actions.picker(task.id, 'checklist'), 0))}>{t('task.addChecklistShort')}</MenuItem>}
                          {rights.edit && !task.completedAt && !p.fixedOrder && (
                            <MenuItem onSelect={panel('NextStepDialog', () => import('./NextStepDialog.js'), () => setTimeout(() => openNextStep(task, (x) => actions.open(x.id)), 0))}>{t('task.completeFollowUp')}</MenuItem>
                          )}
                        </>
                      ),
                    },
                    {
                      key: 'organize',
                      items: (
                        <>
                          {areasEnabled && rights.edit && !rights.guest && !task.parentId && <MenuItem onSelect={panel('TaskAreaMoveDialog', () => import('./TaskAreaMoveDialog.js'), () => setTimeout(() => openTaskAreaMove(task), 0))} data-menu-action="move-area">{t('taskArea.menu')}</MenuItem>}
                          {canMoveElsewhere && (
                            <MenuItem onSelect={panel('TargetPicker', () => import('../../ui/TargetPicker.js'), () => onMove())} data-menu-action="move">
                              {t('menu.moveToShort')}
                            </MenuItem>
                          )}
                          {!p.fixedOrder && rights.edit && (
                            <>
                              <MenuItem disabled={index === 0} onSelect={() => actions.move(task, index - 1)}>
                                {t('task.up')}
                              </MenuItem>
                              <MenuItem disabled={index >= count - 1} onSelect={() => actions.move(task, index + 1)}>
                                {t('task.down')}
                              </MenuItem>
                              <MenuItem disabled={index === 0} onSelect={() => actions.move(task, 0)}>
                                {t('task.top')}
                              </MenuItem>
                              <MenuItem disabled={index >= count - 1} onSelect={() => actions.move(task, count - 1)}>
                                {t('task.bottom')}
                              </MenuItem>
                            </>
                          )}
                          {!p.fixedOrder && <MenuItem onSelect={() => onPin()}>{t('myday.pin')}</MenuItem>}
                          {!p.fixedOrder && !rights.guest && <MenuItem onSelect={() => selection.start(task.id)}>{t('select.start')}</MenuItem>}
                        </>
                      ),
                    },
                    {
                      key: 'collaborate',
                      items: overviewEnabled(task.projectId) && !rights.guest && <MenuItem onSelect={() => setTaskPinned(task, !task.onOverview)}>{task.onOverview ? t('pin.off') : t('pin.on')}</MenuItem>,
                    },
                    {
                      key: 'remove',
                      items: rights.remove && (
                        <MenuItem danger onSelect={() => void archiveTask(task)}>
                          {t('task.delete')}
                        </MenuItem>
                      ),
                    },
                  ]}
                />
              );
}

