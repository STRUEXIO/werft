import { describe, expect, it } from 'vitest';
import { reminderPresets } from './presets.js';

describe('Später erinnern – Vorschläge (P23)', () => {
  it('Dienstag 10 Uhr: in 3 Std., heute Abend, morgen 8 Uhr, Montag 8 Uhr', () => {
    const p = reminderPresets(new Date(2026, 9, 27, 10, 12));
    expect(p.map((x) => x.key)).toEqual(['later', 'evening', 'tomorrow', 'monday']);
    expect(p[0]!.at).toEqual(new Date(2026, 9, 27, 13, 12));
    expect(p[1]!.at).toEqual(new Date(2026, 9, 27, 18));
    expect(p[2]!.at).toEqual(new Date(2026, 9, 28, 8));
    expect(p[3]!.at).toEqual(new Date(2026, 10, 2, 8));
  });
  it('Sonntag 20 Uhr: kein „heute Abend“, Montag = morgen (nicht doppelt)', () => {
    const p = reminderPresets(new Date(2026, 10, 1, 20));
    expect(p.map((x) => x.key)).toEqual(['later', 'tomorrow']);
  });
  it('Montag früh: „Montag“ ist der nächste Montag', () => {
    const p = reminderPresets(new Date(2026, 10, 2, 7));
    expect(p.at(-1)).toEqual({ key: 'monday', at: new Date(2026, 10, 9, 8) });
  });
});
