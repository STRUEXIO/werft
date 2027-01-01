import { locale, t } from '../../i18n/index.js';

type Item = { taskId: string; id: string; name: string; createdAt: string };

/** Number the current siblings, never the order in which live updates arrived. */
export function attachmentLabels(items: readonly Item[]) {
  const groups = new Map<string, Item[]>();
  const labels = new Map<string, string>();
  for (const item of items) {
    const key = item.taskId + '/' + item.name.normalize().toLowerCase();
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
    group.forEach((item, index) => {
      const time = new Date(item.createdAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' });
      labels.set(item.id, t('attach.position', { n: index + 1, count: group.length, time }));
    });
  }
  return labels;
}
