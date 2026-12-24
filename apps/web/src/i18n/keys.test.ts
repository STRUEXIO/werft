import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// Load dictionaries during collection; cold transforms must not consume the assertion timeout.
import { en } from './en.js';
import { enLazy } from './enLazy.js';
import { de } from './de.js';
import { deLazy } from './deLazy.js';

/**
 * ADR 0121: Ein Textschlüssel gehört genau einer Datei und steht dort genau einmal. Doppelte Schlüssel überschreiben
 * still (0.121 „Einrichtung“ wurde zu „Werft einrichten“, weil `setup.title` schon der Instanz-Einrichtung gehörte).
 */
describe('Textschlüssel', () => {
  const keys = (file: string) => [...readFileSync(join(__dirname, file), 'utf8').matchAll(/(?:^ {2}|, )(['"])([^'"]+)\1:/gm)].map((m) => m[2]!);
  it('kein Schlüssel doppelt – weder in einer Datei noch über de.ts und deLazy.ts hinweg', () => {
    const all = [...keys('de.ts'), ...keys('deLazy.ts')];
    const seen = new Set<string>();
    const dup = all.filter((k) => (seen.has(k) ? true : (seen.add(k), false)));
    expect(dup).toEqual([]);
  });
  it('English (reference) and German have exactly the same keys', () => {
    const en = [...keys('en.ts'), ...keys('enLazy.ts')].sort();
    const de = [...keys('de.ts'), ...keys('deLazy.ts')].sort();
    expect(de).toEqual(en);
  });
  it('placeholders match between English and German', () => {
    const all = { ...en, ...enLazy } as Record<string, string>;
    const ger = { ...de, ...deLazy } as Record<string, string>;
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    const off = Object.keys(all).filter((k) => vars(all[k]!) !== vars(ger[k] ?? ''));
    expect(off).toEqual([]);
  });
});
