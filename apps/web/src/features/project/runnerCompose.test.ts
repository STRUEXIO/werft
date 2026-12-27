import { expect, it } from 'vitest';
import { runnerCompose } from './runnerCompose.js';

it.each(['mock', 'codex'] as const)('generates a standalone %s configuration with private state', (type) => {
  const config = runnerCompose('https://werft.example.org:8443', type, '012345abcdef')!;
  expect(config.content).toContain('target: ' + type);
  expect(config.content).toContain('WERFT_RUNNER_URL: "https://werft.example.org:8443"');
  expect(config.content).toContain('name: werft-runner-' + type + '-012345abcdef');
  expect(config.command).toContain(config.file);
  expect(config.content).toContain('state:/state');
  expect(config.content).not.toMatch(/\$\{|privileged:|docker\.sock|ports:|token|password/i);
});

it.each(['http://localhost:3100', 'https://user@example.org', 'https://example.org/path', 'https://example.org?x=1'])(
  'rejects unsuitable container origin %s',
  (origin) => {
    expect(runnerCompose(origin, 'mock', '012345abcdef')).toBeNull();
  }
);

it('enables chat only for an explicitly opted-in Codex runner and keeps its state volume', () => {
  const generate = (type: 'mock' | 'codex', chat?: boolean) =>
    runnerCompose('https://werft.example.org', type, '012345abcdef', chat)!;
  const initial = generate('codex');
  expect(initial.content).toContain('WERFT_AGENT_CHAT: "0"');
  expect(generate('mock', true).content).toContain('WERFT_AGENT_CHAT: "0"');
  expect(generate('codex', true).content).toBe(initial.content.replace('WERFT_AGENT_CHAT: "0"', 'WERFT_AGENT_CHAT: "1"'));
});
