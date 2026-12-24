import { addDays } from '@werft/domain';

/**
 * Abnahme 0.58 F05: „Bis morgen zurückstellen“ – gespeichert wird der lokale Kalendertag, an dem der Schritt wieder
 * erscheint (ausschließlich: heute < Wiederanzeigetag = verborgen). Tage werden als Kalendertage gerechnet, nie als
 * 24 Stunden – so stimmt es auch an Monatsenden und bei der Zeitumstellung.
 */
export const showAgainOn = (today: string) => addDays(today, 1);
export const isSnoozed = (againOn: string, today: string) => today < againOn;

/** Millisekunden bis zur nächsten lokalen Mitternacht (Zeitumstellung: der Tag hat 23 oder 25 Stunden) */
export function msToLocalMidnight(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return next.getTime() - now.getTime();
}
