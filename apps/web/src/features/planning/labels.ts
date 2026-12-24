import '../../i18n/deLazy.js';
import { t, type MessageKey } from '../../i18n/index.js';

/** Day planning texts live in the dictionaries under `planning.*` (en: enLazy.ts, de: deLazy.ts). */
type PlanningKey = Extract<MessageKey, `planning.${string}`> extends `planning.${infer K}` ? K : never;
export const p = (key: PlanningKey) => t(('planning.' + key) as MessageKey);
