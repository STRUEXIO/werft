import { expect, it } from 'vitest';
import { agentDiff } from './agentDiff.js';

it('highlights a word replacement without marking the whole paragraph', () => {
  expect(agentDiff('The old draft.', 'The new draft.')).toEqual([
    { kind: 'same', text: 'The ' },
    { kind: 'del', text: 'old' },
    { kind: 'add', text: 'new' },
    { kind: 'same', text: ' draft.' },
  ]);
});

it.each([
  ['', 'First draft'],
  ['Remove all', ''],
  ['Same text', 'Same text'],
  ['## Title\r\n\n- café ☕', '## Title\n\n- cafe\u0301 🫖'],
  ['a  b\tc!', 'a b c?'],
  ['one two one', 'two one two'],
  ['x '.repeat(1100), 'y '.repeat(1100)],
])('preserves both versions exactly in case %#', (before, after) => {
  const parts = agentDiff(before, after);
  expect(parts.filter(p => p.kind !== 'add').map(p => p.text).join('')).toBe(before);
  expect(parts.filter(p => p.kind !== 'del').map(p => p.text).join('')).toBe(after);
});
