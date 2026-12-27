import { expect, it } from 'vitest';
import { agentMatches, mentionName, startsRequest } from './agentMention.js';

it('suggests a confirmed assigned agent only where the server accepts a request', () => {
  expect(agentMatches('Mina Lee', '', 1)).toBe(true);
  expect(agentMatches('Mina Lee', 'LEE', 1)).toBe(true);
  expect(agentMatches('Mina Lee', 'Theo', 1)).toBe(false);
  expect(agentMatches('Mina Lee', '', 5)).toBe(false);
  expect(agentMatches(undefined, '', 1)).toBe(false);
});

it('keeps the picker closed when typing instructions after a complete name', () => {
  expect(startsRequest('Mina Lee', 'Mina L')).toBe(false);
  expect(startsRequest('Mina', 'Minaret')).toBe(false);
  expect(startsRequest('Mina Lee', 'mina lee shorten this')).toBe(true);
  expect(startsRequest('Mina', 'Mina: revise')).toBe(true);
});

it('reserves the assistant aliases and honors start permissions', () => {
  const agent = { name: 'Writer', canStart: true, confirmed: true } as NonNullable<Parameters<typeof mentionName>[0]>;
  expect(mentionName(agent)).toBe('Writer');
  expect(mentionName({ ...agent, confirmed: false })).toBeUndefined();
  expect(mentionName({ ...agent, canStart: false })).toBeUndefined();
  for (const name of ['AI', 'ki']) expect(mentionName({ ...agent, name })).toBeUndefined();
});
