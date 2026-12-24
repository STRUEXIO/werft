import { describe, expect, it } from 'vitest';
import { addWorkdays, easterSunday, fromAnchor, holidayCheck, holidaysOf } from './index.js';

describe('Public Holiday Calendar (ADR 0102)', () => {
  it('Easter Sunday', () => {
    expect(['2024', '2025', '2026', '2027', '2028'].map((y) => easterSunday(Number(y)))).toEqual(['2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2028-04-16']);
  });
  it('Baden-Württemberg has twelve public holidays in 2026, including Epiphany, Corpus Christi and All Saints’ Day.', () => {
    const bw = holidaysOf(2026, 'DE-BW');
    expect(bw).toHaveLength(12);
    expect(bw.map((h) => h.day)).toEqual(['2026-01-01', '2026-01-06', '2026-04-03', '2026-04-06', '2026-05-01', '2026-05-14', '2026-05-25', '2026-06-04', '2026-10-03', '2026-11-01', '2026-12-25', '2026-12-26']);
    expect(holidaysOf(2026, 'DE').map((h) => h.name)).not.toContain('Fronleichnam');
    expect(holidaysOf(2026, 'DE-SN').find((h) => h.name === 'Buß- und Bettag')!.day).toBe('2026-11-18');
    expect(holidaysOf(2026, 'DE-BE').map((h) => h.name)).toContain('Internationaler Frauentag');
    expect(holidaysOf(2026, 'none')).toEqual([]);
  });
  it('Busy days skip holidays: Green Thursday + 1 busy day in BW = Tuesday after Easter', () => {
    const bw = holidayCheck('DE-BW');
    expect(addWorkdays('2026-04-02', 1)).toBe('2026-04-03'); // without calendar: Good Friday
    expect(addWorkdays('2026-04-02', 1, bw)).toBe('2026-04-07');
    expect(addWorkdays('2026-04-07', -1, bw)).toBe('2026-04-02');
    expect(fromAnchor('2026-06-03', 1, 'workdays', bw)).toBe('2026-06-05'); // Fronleichnam skipped
    expect(fromAnchor('2026-06-03', 1, 'workdays', holidayCheck('DE-HH'))).toBe('2026-06-04');
    expect(fromAnchor('2026-06-03', 1, 'days', bw)).toBe('2026-06-04');
  });
});
