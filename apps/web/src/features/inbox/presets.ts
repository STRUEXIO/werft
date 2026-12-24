/** Vorschläge für „Später erinnern“: in 3 Stunden, heute Abend (18 Uhr), morgen 8 Uhr, Montag 8 Uhr */
export function reminderPresets(now = new Date()): { key: 'later' | 'evening' | 'tomorrow' | 'monday'; at: Date }[] {
  const at = (days: number, h: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  const later = new Date(now.getTime() + 3 * 3_600_000);
  later.setSeconds(0, 0);
  const out: { key: 'later' | 'evening' | 'tomorrow' | 'monday'; at: Date }[] = [{ key: 'later', at: later }];
  if (now.getHours() < 15) out.push({ key: 'evening', at: at(0, 18) });
  out.push({ key: 'tomorrow', at: at(1, 8) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  if (toMonday > 1) out.push({ key: 'monday', at: at(toMonday, 8) });
  return out;
}
