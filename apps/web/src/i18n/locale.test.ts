import { describe, expect, it } from 'vitest';
import { localeFrom, usableTag } from './index.js';

/** 0.301.1: odd browser tags must never break the app (blank page) */
describe('formatting locale from browser tags', () => {
  it('cleans system locales and rejects what Intl cannot use', () => {
    expect(usableTag('en-US@posix')).toBe('en-US');
    expect(usableTag('de_DE@euro')).toBe('de-DE');
    expect(usableTag('de_DE.UTF-8')).toBe('de-DE');
    expect(usableTag('C')).toBeNull();
    expect(usableTag('')).toBeNull();
    expect(usableTag('x-ö-kaputt')).toBeNull();
    expect(usableTag('de-CH')).toBe('de-CH');
  });
  it('picks the regional variant of the active language, else the default', () => {
    expect(localeFrom(['en-US@posix', 'de'], 'en')).toBe('en-US');
    expect(localeFrom(['C', 'POSIX'], 'de')).toBe('de-DE');
    expect(localeFrom(['de_AT@euro'], 'de')).toBe('de-AT');
    expect(localeFrom([undefined, 'fr-FR'], 'en')).toBe('en-GB');
    expect(() => new Intl.NumberFormat(localeFrom(['en-US@posix'], 'en'))).not.toThrow();
  });
});
