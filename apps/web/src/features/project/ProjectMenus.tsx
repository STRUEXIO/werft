import '../../i18n/deLazy.js';
import { Archive, ArchiveRestore, ArrowRightLeft, CalendarDays, CircleHelp, ClipboardList, Copy, History, Layers, LayoutGrid, ListChecks, Plus, Rows3, Settings2, Share2, ShieldCheck, SlidersHorizontal, Tag, Trash2, Upload, Users, Download, UserLock, Webhook, Workflow, Sparkles, MoveHorizontal } from 'lucide-react';
import type { ProjectDto } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { MenuGroups, MenuItem } from '../../ui/Menu.js';
import { useMe } from '../../platform/queries.js';
import { currentDisplay, saveDisplay, useDisplayPrefs } from '../../platform/display.js';
import { toast } from '../../platform/toast.js';

/**
 * 0.150 (ADR 0152): Inhalt von Projektmenü und Werkzeugmenü „Aufgaben einrichten“ – getrennt geladen (erst beim Öffnen
 * bzw. im Leerlauf), damit das Startpaket klein bleibt (F13).
 */
type Open = Record<'settings' | 'people' | 'sharing' | 'external' | 'tools' | 'area' | 'mine' | 'plan' | 'auto' | 'hooks' | 'dup' | 'report' | 'activity' | 'help' | 'archive' | 'unarchive' | 'trash' | 'workspace', () => void>;

export function ProjectMenuItems({ project, members, hasAreas, hasPrivate = false, edit, open, onAi }: { project: ProjectDto; members: number; hasAreas: boolean; hasPrivate?: boolean; edit: boolean; open: Open; onAi?: () => void }) {
  const me = useMe();
  const canMove = me.data?.workspaces.some(w => w.id === project.workspaceId && w.role === 'admin');
  const fullWidth = useDisplayPrefs().width === 'full';

              // 0.150 (ADR 0152): nach Arbeitszweck gegliedert und unabhängig vom Werkzeug – Projekt, Einrichten,
              // Weiterverwenden, Überblick, Hilfe, Abschluss (Papierkorb immer zuletzt). Aufgabenstruktur steht im
              // Werkzeugmenü „Aufgaben“; Suche und Mein Tag stehen im Kopf (auch am Handy) und fehlen hier.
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
                          <MenuItem onSelect={() => open.people()}>
                            <Users className="size-4" aria-hidden /> {t('project.people')} ({members})
                          </MenuItem>
                          {project.role !== 'guest' && (
                            <MenuItem onSelect={() => setTimeout(open.sharing, 0)}>
                              <Share2 className="size-4" aria-hidden /> {t('share.menu')}
                            </MenuItem>
                          )}
                          {/* W10: externe Zugriffe dieses Projekts überblicken, einzeln beenden, Notfallsperre */}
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
                          {lead && (
                            <MenuItem onSelect={() => setTimeout(open.tools, 0)}>
                              <LayoutGrid className="size-4" aria-hidden /> {t('tools.manage')}
                            </MenuItem>
                          )}
                          {lead && !hasAreas && (
                            <MenuItem onSelect={() => setTimeout(open.area, 0)}>
                              <Layers className="size-4" aria-hidden /> {t('areas.addFirst')}
                            </MenuItem>
                          )}
                          {/* ADR 0210: eigener privater Bereich – auch ohne Bereiche im Projekt */}
                          {edit && !hasPrivate && (
                            <MenuItem onSelect={() => setTimeout(open.mine, 0)}>
                              <UserLock className="size-4" aria-hidden /> {t('areas.private.add')}
                            </MenuItem>
                          )}
                          {/* ADR 0062: Stichtage, Rollen und Bausteine aus einer Vorlage */}
                          {lead && (
                            <MenuItem onSelect={() => setTimeout(open.plan, 0)}>
                              <CalendarDays className="size-4" aria-hidden /> {t('plan.menu')}
                            </MenuItem>
                          )}
                          {/* ADR 0066: Abläufe (Knöpfe) und – für die Leitung – Regeln */}
                          {edit && (
                            <MenuItem onSelect={() => setTimeout(open.auto, 0)}>
                              <Workflow className="size-4" aria-hidden /> {t('auto.menu')}
                            </MenuItem>
                          )}
                          {/* F15 (ADR 0294): KI-Assistent, wenn die Instanz eine Schnittstelle hat */}
                          {onAi && (
                            <MenuItem onSelect={() => setTimeout(onAi, 0)}>
                              <Sparkles className="size-4" aria-hidden /> {t('ai.menu')}
                            </MenuItem>
                          )}
                          {/* ADR 0095: Integrationen (Webhooks) nur für die Projektleitung */}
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
                          {/* ADR 0091: Statusbericht (für alle, gefiltert nach Sicht) */}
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
                      // AF10: ab sm steht die Hilfe als Knopf im Kopf – hier nur am Handy (keine doppelten Wege)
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
                          {/* ADR 0122: Archivieren mit klarer Wirkung (nicht rot); archiviert: Wiederherstellen */}
                          {project.archived ? (
                            <MenuItem onSelect={() => open.unarchive()} data-menu-action="unarchive">
                              <ArchiveRestore className="size-4" aria-hidden /> {t('pmenu.unarchive')}
                            </MenuItem>
                          ) : (
                            <MenuItem onSelect={() => setTimeout(open.archive, 0)} data-menu-action="archive">
                              <Archive className="size-4" aria-hidden /> {t('archive.menu')}
                            </MenuItem>
                          )}
                          {/* ADR 0125: Papierkorb – immer der letzte Eintrag */}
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
  /** 0.201.0: Import nur mit Bearbeitungsrecht; Export für alle, die die Ansicht sehen */
  canEdit: boolean;
  onExport: () => void;
}

/** Werkzeugmenü „Aufgaben einrichten“: Arbeiten (Auswählen, Import) · Einrichten (Gliedern, Abschnitt, Labels, Felder) */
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
                  {/* 0.63: mehrere Aufgaben auf einmal (auch für Gäste mit Bearbeiten – ohne neue Status/Labels) */}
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
                  {/* P18: eigene Felder – verwalten wie Labels */}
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
