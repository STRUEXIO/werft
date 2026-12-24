import { describe, expect, it } from 'vitest';
import { splitFences } from './codeFences.js';

describe('Codeblöcke in Klartext (```)', () => {
  it('lässt Text ohne Zaun unverändert', () => {
    expect(splitFences('Hallo `x` Welt')).toEqual([{ kind: 'text', text: 'Hallo `x` Welt' }]);
  });
  it('trennt Text und Code, Sprache und Einrückung bleiben unberührt', () => {
    expect(splitFences('Log:\n```bash\n  docker compose logs -f\nexit 1\n```\nDanach')).toEqual([
      { kind: 'text', text: 'Log:\n' },
      { kind: 'code', code: '  docker compose logs -f\nexit 1' },
      { kind: 'text', text: 'Danach' },
    ]);
  });
  it('erkennt mehrere Blöcke und einen Block am Ende', () => {
    expect(splitFences('```\na\n```\n```\nb\n```').map((p) => p.kind)).toEqual(['code', 'code']);
  });
  it('ein offener Zaun bleibt Text', () => {
    expect(splitFences('```\nnoch nicht fertig')).toEqual([{ kind: 'text', text: '```\nnoch nicht fertig' }]);
  });
});
