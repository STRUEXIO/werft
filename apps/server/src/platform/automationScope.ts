import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Ongoing Automation (ADR 0066): Chain depth and involved rules for signals generated during rule execution –
 * so rules do not trigger each other endlessly.
 */
export interface AutomationScope {
  depth: number;
  chain: string[];
  ruleName: string;
}
export const automationScope = new AsyncLocalStorage<AutomationScope>();
