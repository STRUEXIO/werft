import { downloadRecord } from './fileRecord.js';
import '../../i18n/deLazy.js';
import { Archive, ArchiveRestore, ArrowRightLeft, CalendarDays, CircleHelp, ClipboardList, Copy, History, Layers, LayoutGrid, ListChecks, Plus, Rows3, Settings2, Share2, ShieldCheck, SlidersHorizontal, Tag, Trash2, Upload, Users, Download, UserLock, Webhook, Workflow, Sparkles, MoveHorizontal } from 'lucide-react';
import type { ProjectDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { MenuGroups, MenuItem } from '../../ui/Menu.js';
import { useMe } from '../../platform/queries.js';
import { currentDisplay, saveDisplay, useDisplayPrefs } from '../../platform/display.js';
import { toast } from '../../platform/toast.js';

/**
 * 0.150 (ADR 0152): Contents of the project menu and the tool menu “Set up tasks” – loaded separately (only
 * when opening or when idling) to keep the starter package small (F13).
 */
type Open = Record<'agents' | 'settings' | 'people' | 'sharing' | 'external' | 'tools' | 'area' | 'mine' | 'plan' | 'auto' | 'hooks' | 'dup' | 'report' | 'activity' | 'help' | 'archive' | 'unarchive' | 'trash' | 'workspace', () => void>;

export function ProjectMenuItems({ project, canManageTools, members, hasAreas, hasPrivate = false, edit, open, onAi }: { project: ProjectDto; canManageTools: boolean; members: number; hasAreas: boolean; hasPrivate?: boolean; edit: boolean; open: Open; onAi?: () => void }) {
  const me = useMe();
  const canMove = me.data?.workspaces.some(w => w.id === project.workspaceId && w.role === 'admin');
  const fullWidth = useDisplayPrefs().width === 'full';

              // 0.150 (ADR 0152): structured by purpose and independent of tool – project, setup,
              // Continue using, overview, help, conclusion (paper basket always last).
              // Tool menu “Tasks”; Search and My Day are in the head (also on the mobile phone) and are missing here.
              const lead = project.role === 'lead';
              const wide = typeof window !== 'undefined' && window.matchMedia?.('(min-width: 640px)').matches;
              return (
                <MenuGroups
                  groups={[
                    {
                      key: 'project',
                      label: t('pmenu.project'),
                      items: (
                        <>
                          {lead && (
                            <MenuItem onSelect={() => setTimeout(open.settings, 0)}>
                              <Settings2 className="size-4" aria-hidden /> {t('settings.menu')}
                            </MenuItem>
                          )}
                          {edit&&me.data?.agents&&<MenuItem onSelect={()=>setTimeout(open.agents,0)}><Sparkles className="size-4" aria-hidden/>{t('agents.title')}</MenuItem>}
                          <MenuItem onSelect={() => open.people()}>
                            <Users className="size-4" aria-hidden /> {t('project.people')} ({members})
                          </MenuItem>
                          {project.role !== 'guest' && (
                            <MenuItem onSelect={() => setTimeout(open.sharing, 0)}>
                              <Share2 className="size-4" aria-hidden /> {t('share.menu')}
                            </MenuItem>
                          )}
                          {/* W10: Overview external accesses of this project, individually terminate, emergency block */}
                          {lead && (
                            <MenuItem onSelect={() => open.external()}>
                              <ShieldCheck className="size-4" aria-hidden /> {t('ext.menu')}
                            </MenuItem>
                          )}
                        </>
                      ),
                    },
                    {
                      key: 'setup',
                      label: t('pmenu.setup'),
                      items: (
                        <>
                          {canManageTools && (
                            <MenuItem onSelect={() => setTimeout(open.tools, 0)}>
                              <LayoutGrid className="size-4" aria-hidden /> {t('tools.manage')}
                            </MenuItem>
                          )}
                          {lead && !hasAreas && (
                            <MenuItem onSelect={() => setTimeout(open.area, 0)}>
                              <Layers className="size-4" aria-hidden /> {t('areas.addFirst')}
                            </MenuItem>
                          )}
                          {/* ADR 0210: own private area – even without areas in the project */}
                          {edit && !hasPrivate && (
                            <MenuItem onSelect={() => setTimeout(open.mine, 0)}>
                              <UserLock className="size-4" aria-hidden /> {t('areas.private.add')}
                            </MenuItem>
                          )}
                          {/* ADR 0062: Deadlines, reels and building blocks from a template */}
                          {lead && (
                            <MenuItem onSelect={() => setTimeout(open.plan, 0)}>
                              <CalendarDays className="size-4" aria-hidden /> {t('plan.menu')}
                            </MenuItem>
                          )}
                          {/* ADR 0066: Procedures (buttons) and – for the line – rules */}
                          {edit && (
                            <MenuItem onSelect={() => setTimeout(open.auto, 0)}>
                              <Workflow className="size-4" aria-hidden /> {t('auto.menu')}
                            </MenuItem>
                          )}
                          {/* F15 (ADR 0294): AI assistant if the instance has an interface */}
                          {onAi && (
                            <MenuItem onSelect={() => setTimeout(onAi, 0)}>
                              <Sparkles className="size-4" aria-hidden /> {t('ai.menu')}
                            </MenuItem>
                          )}
                          {/* ADR 0095: Integrations (webhooks) for project management only */}
                          {lead && (
                            <MenuItem onSelect={() => setTimeout(open.hooks, 0)}>
                              <Webhook className="size-4" aria-hidden /> {t('pmenu.integrations')}
                            </MenuItem>
                          )}
                        </>
                      ),
                    },
                    {
                      key: 'reuse',
                      label: t('pmenu.reuse'),
                      items: project.role !== 'guest' && (
                        <MenuItem onSelect={() => setTimeout(open.dup, 0)}>
                          <Copy className="size-4" aria-hidden /> {t('dup.menu')}
                        </MenuItem>
                      ),
                    },
                    {
                      key: 'overview',
                      label: t('pmenu.overview'),
                      items: (
                        <>
                          {/* ADR 0091: Status report (for all, filtered by view) */}
                          <MenuItem onSelect={() => setTimeout(open.report, 0)}>
                            <ClipboardList className="size-4" aria-hidden /> {t('report.menu')}
                          </MenuItem>
                          <MenuItem onSelect={() => open.activity()}>
                            <History className="size-4" aria-hidden /> {t('activity.title')}
                          </MenuItem>
                          {/* ADR 0373: page width – personal, applies in every project and on every device */}
                          <MenuItem onSelect={() => void toggleWidth(!!me.data)} data-menu-action="width">
                            <MoveHorizontal className="size-4" aria-hidden /> {t(fullWidth ? 'look.widthToFit' : 'look.widthToFull')}
                          </MenuItem>
                        </>
                      ),
                    },
                    {
                      key: 'help',
                      label: t('pmenu.help'),
                      // AF10: from sm the help is in the head as a button – here only on the mobile phone (no double ways)
                      items: !wide && (
                        <MenuItem onSelect={() => setTimeout(open.help, 0)}>
                          <CircleHelp className="size-4" aria-hidden /> {t('help.button')}
                        </MenuItem>
                      ),
                    },
                    {
                      key: 'close',
                      items: lead && (
                        <>
                          {canMove && (
                            <MenuItem onSelect={() => setTimeout(open.workspace, 0)}>
                              <ArrowRightLeft className="size-4" aria-hidden /> {t('workspaceMove.menu')}
                            </MenuItem>
                          )}
                          {/* ADR 0122: Archiving with clear effect (not red); Archived: Restore */}
                          {project.archived ? (
                            <MenuItem onSelect={() => open.unarchive()} data-menu-action="unarchive">
                              <ArchiveRestore className="size-4" aria-hidden /> {t('pmenu.unarchive')}
                            </MenuItem>
                          ) : (
                            <MenuItem onSelect={() => setTimeout(open.archive, 0)} data-menu-action="archive">
                              <Archive className="size-4" aria-hidden /> {t('archive.menu')}
                            </MenuItem>
                          )}
                          <MenuItem onSelect={() => void downloadRecord(project.id)}>
                            <Download className="size-4" aria-hidden /> {t('trash.record')}
                          </MenuItem>
                          {/* ADR 0125: Trash – always the last entry */}
                          <MenuItem danger onSelect={() => setTimeout(open.trash, 0)} data-menu-action="trash">
                            <Trash2 className="size-4" aria-hidden /> {t('trash.menu')}
                          </MenuItem>
                        </>
                      ),
                    },
                  ]}
                />
              );
}

export interface TasksToolProps {
  canManage: boolean;
  canSelect: boolean;
  singleList: boolean;
  onStructure: () => void;
  onSection: () => void;
  onLabels: () => void;
  onFields: () => void;
  onImport: () => void;
  onSelect: () => void;
  /** 0.201.0: Import only with processing right; export for all who see the view */
  canEdit: boolean;
  onExport: () => void;
}

/** Tool menu “Set up tasks”: Work (Select, Import) · Set up (Longs, section, labels, fields) */
export function TasksToolItems(p: TasksToolProps) {
  return (
        <MenuGroups
          groups={[
            {
              key: 'work',
              label: t('tmenu.work'),
              items: (
                <>
                  {p.canSelect && (
                    <MenuItem onSelect={p.onSelect}>
                      <ListChecks className="size-4" aria-hidden /> {t('tmenu.select')}
                    </MenuItem>
                  )}
                  {/* 0.63: several tasks at once (also for guests with editing – without new statuses/labels) */}
                  {p.canEdit && (
                    <MenuItem onSelect={() => setTimeout(p.onImport, 0)}>
                      <Upload className="size-4" aria-hidden /> {t('import.menu')}
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => setTimeout(p.onExport, 0)} data-export-menu="">
                    <Download className="size-4" aria-hidden /> {t('export.view')}
                  </MenuItem>
                </>
              ),
            },
            {
              key: 'setup',
              label: t('tmenu.setup'),
              items: p.canManage && (
                <>
                  <MenuItem onSelect={() => setTimeout(p.onStructure, 0)}>
                    <Rows3 className="size-4" aria-hidden /> {t('structure.menu')}
                  </MenuItem>
                  {p.singleList && (
                    <MenuItem onSelect={p.onSection}>
                      <Plus className="size-4" aria-hidden /> {t('section.add')}
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => setTimeout(p.onLabels, 0)}>
                    <Tag className="size-4" aria-hidden /> {t('tmenu.labels')}
                  </MenuItem>
                  {/* P18: custom fields – manage like labels */}
                  <MenuItem onSelect={() => setTimeout(p.onFields, 0)}>
                    <SlidersHorizontal className="size-4" aria-hidden /> {t('fields.menu')}
                  </MenuItem>
                </>
              ),
            },
          ]}
        />
  );
}

/** ADR 0373: switch the project page width – saved like every display choice (all devices) */
async function toggleWidth(signedIn: boolean) {
  const d = currentDisplay();
  try {
    await saveDisplay({ ...d, width: d.width === 'full' ? 'fit' : 'full' }, signedIn);
  } catch {
    toast(t('error.generic'), { kind: 'error' });
  }
}
