import '../../i18n/deLazy.js';
import { t, type MessageKey } from '../../i18n/index.js';

/** Ergänzungsbericht: was ein Baustein zusätzlich mitbringt – vorher genannt */
export function moduleExtras(tools: string[], forms: number, rules: number, events = 0) {
  return [
    tools.length ? t('bp.modTools', { tools: tools.map((x) => t(`tools.${x}` as MessageKey)).join(', ') }) : '',
    forms ? t('bp.countForms', { n: forms }) : '',
    rules ? t('bp.countRules', { n: rules }) : '',
    events ? t('bp.countEvents', { n: events }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
