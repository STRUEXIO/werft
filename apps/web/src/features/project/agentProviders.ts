import type { AgentPanel, AgentProvider } from '@werft/contracts';
import { t } from '../../i18n/index.js';

export function availableProviders(data: AgentPanel) {
  return data.providers ?? (data.provider ? [data.provider] : []);
}

export function providerLabel(provider: AgentProvider) {
  return (provider.local ? t('agents.localModel') + ' · ' : '') + provider.host + ' · ' + provider.model;
}

export function targetLabel(data: AgentPanel, target: string) {
  const match = availableProviders(data).find((p) => p.target === target);
  return match ? providerLabel(match) : t('agents.changed');
}

export function canUseTarget(data: AgentPanel, target: string) {
  return !!data.usage && data.usage.used < data.usage.limit && availableProviders(data).some((p) => p.target === target);
}

export function unavailable(data: AgentPanel, agent: AgentPanel['agents'][number]) {
  if (agent.dailyLimit != null && agent.today >= agent.dailyLimit) return true;
  return agent.target ? !canUseTarget(data, agent.target) : !agent.online;
}
