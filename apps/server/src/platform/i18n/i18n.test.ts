import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fromAcceptLanguage, tr, translate } from './index.js';

describe('server texts (ADR 0244)', () => {
  it('defaults to English when no instance language is configured', async () => {
    vi.stubEnv('WERFT_LANGUAGE', undefined);
    try {
      vi.resetModules();
      const { config } = await import('../../app/config.js');
      expect(config.defaultLanguage).toBe('en');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('every German source text has an English entry', () => {
    const root = join(__dirname, '../../../../..');
    const out = (() => {
      try {
        return execFileSync('node', [join(root, 'tools/i18n-server-extract.mjs'), '--missing'], { encoding: 'utf8' });
      } catch (e) {
        return (e as { stdout: string }).stdout;
      }
    })();
    expect(JSON.parse(out)).toEqual([]);
  });

  it('translates exact texts and template patterns, including captured fragments', () => {
    expect(translate('Nicht gefunden.', 'en')).toBe('Not found.');
    expect(translate('Höchstens 50 Punkte je Checkliste.', 'en')).toBe('At most 50 items per checklist.');
    expect(translate('Im Ziel sehen eine weitere Person diese Dateien. Bitte ausdrücklich bestätigen.', 'en')).toBe('In the target, one more person see these files. Please confirm explicitly.');
    expect(translate('Im Ziel sehen 3 weitere Personen diese Dateien. Bitte ausdrücklich bestätigen.', 'en')).toBe('In the target, 3 more people see these files. Please confirm explicitly.');
    expect(translate('Unbekannter Text bleibt.', 'en')).toBe('Unbekannter Text bleibt.');
    expect(translate('Nicht gefunden.', 'de')).toBe('Nicht gefunden.');
  });

  it('fills named placeholders', () => {
    expect(tr('en', 'Hallo {name},', { name: 'Ada' })).toBe('Hello Ada,');
    expect(tr('de', 'Hallo {name},', { name: 'Ada' })).toBe('Hallo Ada,');
  });

  it('reads Accept-Language', () => {
    expect(fromAcceptLanguage('fr-FR,fr;q=0.9,en;q=0.8,de;q=0.7')).toBe('en');
    expect(fromAcceptLanguage('de-AT')).toBe('de');
    expect(fromAcceptLanguage('fr')).toBeNull();
  });
});
