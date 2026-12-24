import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { de } from './de.js';
import { deLazy } from './deLazy.js';

/** Nachprüfung 0.111: jede Verlaufs-Aktion des Servers (`meta.action`) hat einen Text – nie einen rohen Schlüssel */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('Verlaufstexte', () => {
  it('jede Server-Aktion ist übersetzt', () => {
    const root = join(__dirname, '../../../server/src');
    const actions = new Set<string>();
    for (const f of files(root)) for (const m of readFileSync(f, 'utf8').matchAll(/action: '([a-z0-9-]+)'/g)) actions.add(m[1]!);
    const special = new Set(['people-added', 'emergency', 'pinned']);
    const keys = new Set([...Object.keys(de), ...Object.keys(deLazy)]);
    const missing = [...actions].filter((a) => !special.has(a) && !keys.has(`activity.${a}`));
    expect(missing).toEqual([]);
  });
});
