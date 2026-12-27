import type { AgentPanel } from '@werft/contracts';

export function mentionName(agent?: AgentPanel['agents'][number]) {
  return agent?.confirmed && agent.canStart && !/^(ai|ki)$/i.test(agent.name) ? agent.name : undefined;
}

// Only the first position of a comment can address the assigned agent.
export function agentMatches(name: string | undefined, query: string, from?: number): name is string {
  return !!name && from === 1 && name.toLowerCase().includes(query.toLowerCase());
}

export function startsRequest(name: string | undefined, query: string) {
  return !!name && query.slice(0, name.length).toLowerCase() === name.toLowerCase() && /^[\s,:]/.test(query.slice(name.length));
}
