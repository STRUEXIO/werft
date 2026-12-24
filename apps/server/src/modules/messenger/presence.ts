import type { ChatStatus } from '@werft/contracts';

// As project presence volatile; after connection disconnection at the latest after 70 seconds offline.
const online = new Map<string, Map<string, { seen: number; active: number }>>();
export function heartbeat(userId: string, tab: string, active: boolean) {
  const now = Date.now();
  const tabs = online.get(userId) ?? new Map();
  for (const [id, p] of tabs) if (now - p.seen > 70_000) tabs.delete(id);
  if (tabs.size < 20 || tabs.has(tab)) tabs.set(tab, { seen: now, active: active ? now : (tabs.get(tab)?.active ?? now - 300_001) });
  online.set(userId, tabs);
  if (online.size > 1000) for (const [id, ts] of online) if ([...ts.values()].every(p => now - p.seen > 70_000)) online.delete(id);
}
export function statusOf(userId: string, selected: ChatStatus = 'available'): ChatStatus {
  if (selected === 'offline') return 'offline';
  const now = Date.now(), tabs = [...online.get(userId)?.values() ?? []].filter(p => now - p.seen <= 70_000);
  if (!tabs.length) return 'offline';
  if (selected !== 'available') return selected;
  return tabs.some(p => now - p.active < 300_000) ? 'available' : 'away';
}
