import { describe, expect, it } from 'vitest';
import { splitFences } from './codeFences.js';

describe('Code blocks in plain text (```)', () => {
  it('leaves text without fence unchanged', () => {
    expect(splitFences('Hallo `x` Welt')).toEqual([{ kind: 'text', text: 'Hallo `x` Welt' }]);
  });
  it('separate text and code, language and indentation remain unaffected', () => {
    expect(splitFences('Log:\n```bash\n  docker compose logs -f\nexit 1\n```\nDanach')).toEqual([
      { kind: 'text', text: 'Log:\n' },
      { kind: 'code', code: '  docker compose logs -f\nexit 1' },
      { kind: 'text', text: 'Danach' },
    ]);
  });
  it('recognizes several blocks and one block at the end', () => {
    expect(splitFences('```\na\n```\n```\nb\n```').map((p) => p.kind)).toEqual(['code', 'code']);
  });
  it('An open fence remains text', () => {
    expect(splitFences('```\nnoch nicht fertig')).toEqual([{ kind: 'text', text: '```\nnoch nicht fertig' }]);
  });
});
