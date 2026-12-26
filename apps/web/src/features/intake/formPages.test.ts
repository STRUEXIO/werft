import { describe, expect, it } from 'vitest';
import type { FormField } from '@werft/contracts';
import { empty, pagesOf, prefilled } from './formPages.js';

const f = (key: string, kind: FormField['kind'], extra: Partial<FormField> = {}): FormField => ({ key, label: key, kind, required: false, ...extra });

describe('form pages (ADR 0303)', () => {
  it('splits at sections with a page break, never into an empty first page', () => {
    const fs = [f('start', 'section', { page: true }), f('a', 'text'), f('mid', 'section'), f('b', 'text'), f('p2', 'section', { page: true }), f('c', 'text')];
    expect(pagesOf(fs).map((p) => p.map((x) => x.key))).toEqual([['start', 'a', 'mid', 'b'], ['p2', 'c']]);
    expect(pagesOf([f('a', 'text')])).toHaveLength(1);
  });

  it('prefills only marked fields of allowed kinds and only known options', () => {
    const fs = [f('name', 'text', { prefill: true }), f('kurs', 'choice', { prefill: true, options: ['A', 'B'] }), f('art', 'choice', { prefill: true, options: ['X'] }), f('geheim', 'text'), f('lang', 'long', { prefill: true })];
    expect(prefilled(fs, '?name=%20Lea%20&kurs=B&art=Y&geheim=1&lang=zu')).toEqual({ name: 'Lea', kurs: 'B' });
  });

  it('treats unchecked, blank and empty lists as empty', () => {
    expect([undefined, false, '', []].every((v) => empty(v as never))).toBe(true);
    expect(empty('x') || empty(true) || empty(['a'])).toBe(false);
  });
});

describe('embed origins from the editor (ADR 0304)', () => {
  it('splits by line, comma or space, lowercases, drops trailing slashes and duplicates', async () => {
    const { originsOf } = await import('./FormsSheet.js');
    expect(originsOf('https://www.Beispiel.de/\n\nhttps://verein.example, https://www.beispiel.de')).toEqual(['https://www.beispiel.de', 'https://verein.example']);
    expect(originsOf('  ')).toEqual([]);
  });
});
