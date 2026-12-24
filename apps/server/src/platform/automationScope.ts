import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Laufende Automation (ADR 0066): Kettentiefe und beteiligte Regeln für Signale, die während einer Regelausführung
 * entstehen – so lösen sich Regeln nicht endlos gegenseitig aus. Außerhalb einer Regel: kein Eintrag.
 */
export interface AutomationScope {
  depth: number;
  chain: string[];
  ruleName: string;
}
export const automationScope = new AsyncLocalStorage<AutomationScope>();
