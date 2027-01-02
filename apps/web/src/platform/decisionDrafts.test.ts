import { afterEach, expect, it, vi } from 'vitest';
import { clearDecisionDrafts, readDecision, storeDecision } from './decisionDrafts.js';

afterEach(() => vi.unstubAllGlobals());

it('clears persisted and memory-only drafts for the signing-out account', () => {
  const values: Record<string, string> = {};
  let full = false;
  vi.stubGlobal('sessionStorage', Object.assign(values, {
    setItem(key: string, value: string) {
      if (full) throw new Error('Storage full');
      values[key] = value;
    },
    removeItem(key: string) { delete values[key]; },
    getItem(key: string) { return values[key] ?? null; },
  }));
  const draft = { question: 'Review?', options: [], option: '', context: '', areaId: '',
    dueDate: '', responsibleId: '', requestId: 'request', pending: null };
  const key = (user: string, project: string) => JSON.stringify(['werft.decision.v1', user, project, null, null]);
  const first = key('alice', 'one');
  const second = key('alice', 'two');
  const other = key('alice2', 'one');
  expect(storeDecision(first, draft)).toBe(true);
  expect(storeDecision(other, draft)).toBe(true);
  full = true;
  expect(storeDecision(second, draft)).toBe(false);
  expect(readDecision(second)).toEqual(draft);
  clearDecisionDrafts('alice');
  expect(readDecision(first)).toBeNull();
  expect(readDecision(second)).toBeNull();
  expect(readDecision(other)).toEqual(draft);
});
