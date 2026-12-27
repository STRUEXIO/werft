import type { AgentProvider } from '@werft/contracts';
import { t } from '../../i18n/index.js';
import { providerLabel } from '../project/agentProviders.js';

// A missing API connection must never turn into consent for a runner.
export function chatProvider(provider?: AgentProvider | null) {
  if (provider === undefined) return 'Codex';
  return provider ? providerLabel(provider) : t('agents.unconfigured');
}

export function chatConsent(provider?: AgentProvider | null) {
  if (provider === undefined) return { allowCodex: true };
  return provider ? { target: provider.target } : {};
}
