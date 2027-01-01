import type { ActivityDto } from '@werft/contracts';
import { t, type MessageKey } from '../../i18n/index.js';

function join(parts: string[]): string {
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} und ${parts.at(-1)}`;
}

/** A history entry as a set */
export function activityText(a: ActivityDto, names: Map<string, string>): string {
  const m = a.meta;
  const actor = a.actorName ?? t('activity.someone');
  const vars = { actor, title: m.title ?? '', name: m.name ?? t('list.default'), list: m.list ?? t('list.default'), fields: '', detail: '' };
  if (m.action === 'health') vars.name = t(`health.${m.name}` as MessageKey);
  if (m.action === 'phase') vars.name = t(`phase.${m.name}` as MessageKey);
  if (m.action === 'tool-on' || m.action === 'tool-off') vars.name = t(`tools.${m.name}` as MessageKey);
  if (m.action === 'people-added') {
    const who = (m.added ?? []).map((u) => names.get(u) ?? t('fields.formerMember')).join(', ');
    return m.name ? t('activity.peopleAddedTeam', { actor, name: m.name, detail: who }) : t('activity.peopleAdded', { actor, detail: who });
  }
  if (m.action === 'emergency') return t('activity.emergency', vars);
  if (m.action === 'pinned') return t(m.name === 'off' ? 'activity.unpinned' : 'activity.pinned', vars);
  if (m.action === 'updated') vars.fields = join((m.fields ?? []).map((f) => (f.startsWith('custom:') ? `„${f.slice(7)}“` : t(`field.${f}` as MessageKey))));
  if (m.action === 'assigned') {
    const parts = [...(m.added ?? []).map((u) => `+${names.get(u) ?? t('fields.formerMember')}`), ...(m.removed ?? []).map((u) => `−${names.get(u) ?? t('fields.formerMember')}`)];
    vars.detail = parts.length ? ` (${parts.join(', ')})` : '';
  }
  if (m.action === 'page-version' && m.excerpt) vars.detail = ` (${m.excerpt})`;
  // 0.131: never show technical event keys (e.g. “intake.changed”)
  return m.action ? t(`activity.${m.action}` as MessageKey, vars) : t(a.type === 'intake.changed' ? 'activity.intakeChanged' : 'activity.generic', vars);
}
