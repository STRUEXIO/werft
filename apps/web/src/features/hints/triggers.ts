import type { InfiniteData } from '@tanstack/react-query';
import type { ProjectSnapshotDto, TaskDto, TaskPageDto, TopicDetailDto } from '@werft/contracts';
import '../../i18n/deLazy.js';
import { t } from '../../i18n/index.js';
import { api } from '../../platform/api.js';
import { keys, queryClient } from '../../platform/queries.js';
import { rightsOf } from '../../platform/rights.js';
import { setItemPinned } from '../project/pins.js';
import { setCompleted } from '../project/taskActions.js';
import { requests, suggest } from './hints.js';

/**
 * AF09: die sechs situativen Vorschläge aus dem Briefing. Jeder Auslöser kommt aus der Antwort auf eine EIGENE
 * Änderung (Ausgangskorb dieses Tabs) und prüft vor Zeigen und Handeln erneut am Serverstand. Nichts geschieht
 * automatisch – die Aktion führt erst die Person aus. (Nachgeladen: kostet das Startpaket nichts.)
 */

const go = (to: string, params: Record<string, string>, search: Record<string, string> = {}) =>
  void import('../../app/router.js').then(({ router }) => router.navigate({ to: to as '/p/$projectId', params: params as { projectId: string }, search: search as never }));

const snapshot = (pid: string) => queryClient.getQueryData<ProjectSnapshotDto>(keys.snapshot(pid));
const rights = (pid: string) => rightsOf(snapshot(pid)?.project);
const openTasks = (pid: string) => queryClient.getQueryData<InfiniteData<TaskPageDto, string>>(keys.tasks(pid, 'open'))?.pages.flatMap((p) => p.items) ?? [];
const fresh = (id: string) => api.get<TaskDto>(`/api/tasks/${id}`);

/** Erledigt (eigene Änderung, bestätigt) */
export async function afterComplete(task: TaskDto): Promise<void> {
  // 1 · Letzter offener Vorgänger erledigt → die wartende Aufgabe kann starten (nur mit Zugriff, nur wenn sie wartete)
  // (Die Aufgabe war offen, als ich sie erledigt habe – wer auf sie wartete, war also wirklich blockiert. Der Zähler im
  // Zwischenspeicher kann durch das Live-Ereignis schon 0 sein.)
  const waiting = openTasks(task.projectId).filter((x) => x.dependsOn.includes(task.id));
  for (const w of waiting) {
    const now = await fresh(w.id).catch(() => null);
    if (!now || now.completedAt || now.blockers > 0) continue;
    void suggest({
      kind: 'unblocked',
      text: () => t('hints.unblocked', { title: now.title }),
      action: { label: () => t('hints.openTask'), run: () => go('/p/$projectId', { projectId: now.projectId }, { aufgabe: now.id }) },
      valid: async () => {
        const x = await fresh(now.id);
        return !x.completedAt && x.blockers === 0;
      },
    });
    return;
  }
  // 2 · Alle Teilaufgaben fertig → Hauptaufgabe abschließen anbieten (niemals automatisch)
  // (Steht der Abschluss schon im offenen Unteraufgaben-Fenster, nicht noch einmal vorschlagen – AF04)
  if (task.parentId && rights(task.projectId).edit && !document.querySelector('[data-all-done]')) {
    const parent = await fresh(task.parentId).catch(() => null);
    if (!parent || parent.completedAt || parent.subtaskCount < 2 || parent.subtaskDone < parent.subtaskCount) return;
    const n = parent.subtaskCount;
    void suggest({
      kind: 'subtasks',
      text: () => t('hints.subtasksDone', { n, title: parent.title }),
      action: {
        label: () => t('hints.completeParent'),
        run: async () => {
          const x = await fresh(parent.id);
          if (!x.completedAt) void setCompleted(x, true).catch(() => {});
        },
      },
      valid: async () => {
        const x = await fresh(parent.id);
        return !x.completedAt && x.subtaskCount > 0 && x.subtaskDone === x.subtaskCount;
      },
    });
  }
}

/** 6 · Liste wird umfangreicher: einmalige Strukturhilfe – nur wenn die Liste ohne Abschnitte über die Schwelle wächst */
export const STRUCTURE_THRESHOLD = 25;
export function afterCreate(projectId: string, listId: string): void {
  const snap = snapshot(projectId);
  if (!snap || !rights(projectId).manage || snap.sections.some((x) => x.listId === listId)) return;
  const count = () => openTasks(projectId).filter((x) => x.listId === listId && !x.parentId).length;
  if (count() <= STRUCTURE_THRESHOLD) return;
  void suggest({
    kind: 'structure',
    key: `structure:${listId}`,
    text: () => t('hints.structure', { n: count() }),
    action: {
      label: () => t('hints.structureShow'),
      run: () => {
        requests.structure = projectId;
        go('/p/$projectId', { projectId });
        window.dispatchEvent(new Event('werft:hint-request'));
      },
    },
    valid: () => !(snapshot(projectId)?.sections.some((x) => x.listId === listId) ?? true) && count() > STRUCTURE_THRESHOLD,
  });
}

/** 3 · Wichtige Notiz: beim bewussten „Stand sichern“ fragen, ob sie auf die Übersicht soll (nicht aus dem Text raten) */
export function afterSaveVersion(projectId: string, pageId: string, title: string): void {
  const snap = snapshot(projectId);
  if (!snap?.project.tools.includes('overview') || rights(projectId).guest) return;
  const pinned = async () => (await api.get<{ items: { kind: string; targetId: string }[] }>(`/api/projects/${projectId}/pins`)).items.some((x) => x.kind === 'page' && x.targetId === pageId);
  void suggest({
    kind: 'pin-page',
    key: `pin-page:${pageId}`,
    text: () => t('hints.pinPage', { title }),
    action: { label: () => t('hints.pin'), run: () => setItemPinned(projectId, 'page', pageId, title, true) },
    valid: async () => !(await pinned()),
  });
}

/** 4 · Gesprächsthema geklärt → „Entsteht daraus eine Aufgabe?“; eine schon verknüpfte Aufgabe statt Duplikat */
export function afterResolve(projectId: string, topicId: string): void {
  if (!rights(projectId).edit) return;
  const topic = () => api.get<TopicDetailDto>(`/api/topics/${topicId}`).then((d) => d.topic);
  void topic().then((tp) => {
    if (!tp.resolvedAt) return;
    if (tp.taskId) {
      const taskId = tp.taskId;
      return void suggest({
        kind: 'topic-task',
        key: `topic-task:${topicId}`,
        text: () => t('hints.topicHasTask', { title: tp.title }),
        action: { label: () => t('hints.openTask'), run: () => go('/p/$projectId', { projectId }, { aufgabe: taskId }) },
        valid: async () => !!(await topic()).resolvedAt,
      });
    }
    void suggest({
      kind: 'topic-task',
      key: `topic-task:${topicId}`,
      text: () => t('hints.topicTask', { title: tp.title }),
      action: {
        label: () => t('hints.createTask'),
        run: () => {
          requests.topicTask = topicId;
          go('/p/$projectId/gespraeche', { projectId }, { thema: topicId });
          window.dispatchEvent(new Event('werft:hint-request'));
        },
      },
      valid: async () => {
        const x = await topic();
        return !!x.resolvedAt && !x.taskId;
      },
    });
  }, () => {});
}
