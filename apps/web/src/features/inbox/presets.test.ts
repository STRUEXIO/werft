import { describe, expect, it } from 'vitest';
import { reminderPresets } from './presets.js';

describe('Recall later – Proposals (P23)', () => {
  it('Tuesday 10:00: in 3 hours, tonight, tomorrow 8:00, Monday 8:00', () => {
    const p = reminderPresets(new Date(2026, 9, 27, 10, 12));
    expect(p.map((x) => x.key)).toEqual(['later', 'evening', 'tomorrow', 'monday']);
    expect(p[0]!.at).toEqual(new Date(2026, 9, 27, 13, 12));
    expect(p[1]!.at).toEqual(new Date(2026, 9, 27, 18));
    expect(p[2]!.at).toEqual(new Date(2026, 9, 28, 8));
    expect(p[3]!.at).toEqual(new Date(2026, 10, 2, 8));
  });
  it('Sunday 8 pm: no “tonight”, Monday = tomorrow (not double)', () => {
    const p = reminderPresets(new Date(2026, 10, 1, 20));
    expect(p.map((x) => x.key)).toEqual(['later', 'tomorrow']);
  });
  it('Monday morning: “Monday” is the next Monday', () => {
    const p = reminderPresets(new Date(2026, 10, 2, 7));
    expect(p.at(-1)).toEqual({ key: 'monday', at: new Date(2026, 10, 9, 8) });
  });
});
