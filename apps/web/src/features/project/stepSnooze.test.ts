import { describe, expect, it } from 'vitest';
import { todayIn } from '@werft/domain';
import { isSnoozed, msToLocalMidnight, showAgainOn } from './stepSnooze.js';

process.env.TZ = 'Europe/Berlin';
const day = (iso: string) => todayIn('Europe/Berlin', new Date(iso));

describe('Zurückstellen bis morgen (Abnahme 0.58 F05)', () => {
  it('am 29.10. mittags zurückgestellt → am 30.10. wieder sichtbar', () => {
    const again = showAgainOn(day('2026-10-29T11:00:00Z'));
    expect(again).toBe('2026-10-30');
    expect(isSnoozed(again, day('2026-10-29T22:59:00Z'))).toBe(true); // 23:59 Ortszeit
    expect(isSnoozed(again, day('2026-10-29T23:00:00Z'))).toBe(false); // 00:00 Ortszeit am 30.10.
    expect(isSnoozed(again, day('2026-10-30T10:00:00Z'))).toBe(false);
  });

  it('kurz vor Mitternacht zurückgestellt → wenige Minuten später wieder sichtbar (nächster Kalendertag)', () => {
    const again = showAgainOn(day('2026-10-29T22:58:00Z'));
    expect(isSnoozed(again, day('2026-10-29T22:59:30Z'))).toBe(true);
    expect(isSnoozed(again, day('2026-10-29T23:00:30Z'))).toBe(false);
  });

  it('Monatswechsel und Jahreswechsel', () => {
    expect(showAgainOn('2026-10-31')).toBe('2026-11-01');
    expect(showAgainOn('2026-12-31')).toBe('2027-01-01');
  });

  it('Zeitumstellung: Mitternacht bleibt Mitternacht (25-Stunden-Tag am 25.10.2026)', () => {
    // 24.10. 12:00 Ortszeit (Sommerzeit) → Mitternacht 25.10. = 12 Stunden
    expect(msToLocalMidnight(new Date('2026-10-24T10:00:00Z'))).toBe(12 * 3_600_000);
    // 25.10. 00:30 Ortszeit (noch Sommerzeit) → nächste Mitternacht nach 24,5 Stunden (Uhr wird zurückgestellt)
    expect(msToLocalMidnight(new Date('2026-10-24T22:30:00Z'))).toBe(24.5 * 3_600_000);
    // „morgen“ ist trotzdem der nächste Kalendertag
    expect(showAgainOn(day('2026-10-24T22:30:00Z'))).toBe('2026-10-26');
  });
});
