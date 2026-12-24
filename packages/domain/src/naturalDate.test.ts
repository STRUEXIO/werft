import { describe, expect, it } from 'vitest';
import { parseNaturalDay, splitDueSuffix } from './naturalDate.js';
import { holidayCheck } from './holidays.js';

const thu = '2026-12-10'; // Thursday
describe('natürliche Datumseingabe (0.313)', () => {
  it('Tage', () => {
    expect(parseNaturalDay('heute', thu)).toBe('2026-12-10');
    expect(parseNaturalDay('Morgen', thu)).toBe('2026-12-11');
    expect(parseNaturalDay('übermorgen', thu)).toBe('2026-12-12');
    expect(parseNaturalDay('bis morgen', thu)).toBe('2026-12-11');
  });
  it('Wochentage: nächster nach heute; „nächsten“ = in der nächsten Woche', () => {
    expect(parseNaturalDay('Fr', thu)).toBe('2026-12-11');
    expect(parseNaturalDay('freitag', thu)).toBe('2026-12-11');
    expect(parseNaturalDay('Do', thu)).toBe('2026-12-17');
    expect(parseNaturalDay('Mo.', thu)).toBe('2026-12-14');
    expect(parseNaturalDay('nächsten Freitag', thu)).toBe('2026-12-18');
    expect(parseNaturalDay('next monday', thu)).toBe('2026-12-14');
    expect(parseNaturalDay('friday', thu)).toBe('2026-12-11');
  });
  it('Wochen, Monate, Enden', () => {
    expect(parseNaturalDay('nächste Woche', thu)).toBe('2026-12-14');
    expect(parseNaturalDay('in 3 Tagen', thu)).toBe('2026-12-13');
    expect(parseNaturalDay('in einer Woche', thu)).toBe('2026-12-17');
    expect(parseNaturalDay('in 2 weeks', thu)).toBe('2026-12-24');
    expect(parseNaturalDay('in 1 Monat', '2027-01-31')).toBe('2027-02-28');
    expect(parseNaturalDay('Ende Monat', thu)).toBe('2026-12-31');
    expect(parseNaturalDay('Ende Woche', thu)).toBe('2026-12-11');
    expect(parseNaturalDay('Ende Woche', '2026-12-12')).toBe('2026-12-18');
    expect(parseNaturalDay('nächster Werktag', '2026-12-11')).toBe('2026-12-14');
  });
  it('Kalenderdaten: ohne Jahr dieses Jahr, mehr als einen Monat zurück → nächstes Jahr', () => {
    expect(parseNaturalDay('24.12.', thu)).toBe('2026-12-24');
    expect(parseNaturalDay('5.3.', thu)).toBe('2027-03-05');
    expect(parseNaturalDay('20.11.', thu)).toBe('2026-11-20');
    expect(parseNaturalDay('5.3.28', thu)).toBe('2028-03-05');
    expect(parseNaturalDay('5. März', thu)).toBe('2027-03-05');
    expect(parseNaturalDay('march 5 2027', thu)).toBe('2027-03-05');
    expect(parseNaturalDay('2027-01-05', thu)).toBe('2027-01-05');
    expect(parseNaturalDay('31.2.', thu)).toBeNull();
  });
  it('Unbekanntes → null', () => {
    expect(parseNaturalDay('irgendwann', thu)).toBeNull();
    expect(parseNaturalDay('', thu)).toBeNull();
    expect(parseNaturalDay('in vielen Tagen', thu)).toBeNull();
  });
});

describe('Werktag mit Feiertagen (0.313)', () => {
  it('überspringt Feiertage der Region', () => {
    const bw = holidayCheck('DE-BW');
    // Mi 23.12.2026 → Do 24.12. ist Werktag (kein gesetzlicher Feiertag)
    expect(parseNaturalDay('nächster Werktag', '2026-12-23', bw)).toBe('2026-12-24');
    // Do 24.12. → 25./26. Feiertage, 27. Sonntag → Mo 28.12.
    expect(parseNaturalDay('nächster Werktag', '2026-12-24', bw)).toBe('2026-12-28');
    expect(parseNaturalDay('nächster Werktag', '2026-12-24')).toBe('2026-12-25');
    // Di 5.1.2027 → 6.1. Heilige Drei Könige in BW
    expect(parseNaturalDay('werktag', '2027-01-05', bw)).toBe('2027-01-07');
  });
});

describe('Datum am Ende eines Aufgabentitels (0.313)', () => {
  const thu = '2026-12-10';
  it('erkennt Markerwörter, @ und eindeutige Formen', () => {
    expect(splitDueSuffix('Bericht schreiben bis Freitag', thu)).toEqual({ title: 'Bericht schreiben', dueDate: '2026-12-11', phrase: 'bis Freitag' });
    expect(splitDueSuffix('Anruf Bank am 5.3.', thu)).toMatchObject({ title: 'Anruf Bank', dueDate: '2027-03-05' });
    expect(splitDueSuffix('Angebot @nächsten Montag', thu)).toMatchObject({ title: 'Angebot', dueDate: '2026-12-14', phrase: '@nächsten Montag' });
    expect(splitDueSuffix('Folien morgen', thu)).toMatchObject({ title: 'Folien', dueDate: '2026-12-11' });
    expect(splitDueSuffix('Plakat drucken 24.12.', thu)).toMatchObject({ title: 'Plakat drucken', dueDate: '2026-12-24' });
    expect(splitDueSuffix('Abrechnung bis Ende Monat', thu)).toMatchObject({ title: 'Abrechnung', dueDate: '2026-12-31' });
    expect(splitDueSuffix('Treffen am 5. März 2027', thu)).toMatchObject({ title: 'Treffen', dueDate: '2027-03-05' });
    expect(splitDueSuffix('Review due next friday', thu)).toMatchObject({ title: 'Review', dueDate: '2026-12-18' });
  });
  it('lässt gewöhnliche Titel in Ruhe', () => {
    for (const s of ['Kapitel 3.4 lesen', 'Freitagsrunde vorbereiten', 'Agenda Freitag', 'morgen', 'bis Freitag', 'Version 2.0 testen', 'Treffen am Ende', 'Termin am Bahnhof', '@morgen']) expect(splitDueSuffix(s, thu)).toBeNull();
  });
});
