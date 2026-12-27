import { expect, it } from 'vitest';
import { estimate, totals } from './agentCosts.js';

const usage = { measured: 1, input: 200_000, output: 100_000 };

it('estimates per million input and output tokens with either decimal separator', () => {
  expect(estimate(usage, '2,5', '4.5')).toBe(0.95);
  expect(estimate(usage, '0', '0')).toBe(0);
});

it('keeps missing consumption distinct from an explicit zero', () => {
  expect(estimate({ measured: 0, input: 0, output: 0 }, '1', '1')).toBeNull();
  expect(estimate({ measured: 1, input: 0, output: 0 }, '1', '1')).toBe(0);
});

it.each(['', ' ', '-2', '1e10', '1,2.3', 'Infinity'])('rejects invalid rate %s', (value) => {
  expect(estimate(usage, value, '1')).toBeNull();
  expect(estimate(usage, '1', value)).toBeNull();
});

it('counts assignment starts as a subset of usage across profiles', () => {
  const row = { ...usage, channel: 'api' as const, model: null, target: null, provider: null, name: null, starts: 3, revisions: 1 };
  expect(totals([{ ...row, agentId: 'a', automatic: 2 }, { ...row, agentId: 'b', automatic: 1 }])).toMatchObject({
    starts: 6, automatic: 3, revisions: 2,
  });
});
