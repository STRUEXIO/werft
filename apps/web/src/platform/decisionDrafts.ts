import type { DecisionOption } from '@werft/contracts';

export interface DecisionDraft {
  question: string;
  context: string;
  options: DecisionOption[];
  option: string;
  responsibleId: string;
  dueDate: string;
  areaId: string;
  requestId: string;
  pending: { payload: string; opId: string } | null;
}

const temporary = new Map<string, DecisionDraft>();

export function clearDecisionDrafts(user: string) {
  const prefix = JSON.stringify(['werft.decision.v1', user]).slice(0, -1) + ',';
  for (const key of temporary.keys()) if (key.startsWith(prefix)) temporary.delete(key);
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch {
    // Storage may be disabled.
  }
}

export function storeDecision(key: string, value: DecisionDraft | null) {
  temporary.delete(key);
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    if (value) {
      temporary.set(key, value);
      try { sessionStorage.removeItem(key); } catch { /* Storage disabled */ }
    }
    return false;
  }
}

export function readDecision(key: string): DecisionDraft | null {
  if (temporary.has(key)) return temporary.get(key)!;
  try {
    const draft: DecisionDraft | null = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    return draft && typeof draft.question === 'string' && Array.isArray(draft.options) && draft.requestId ? draft : null;
  } catch {
    return null;
  }
}
