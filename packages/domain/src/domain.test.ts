import { describe, expect, it } from 'vitest';
import { meetingLink, onlineUrl } from './meeting.js';
import { addWorkdays, fromAnchor, isTimeZone, utcToZoned, zonedToUtc } from './dates.js';
import { byPosition, keyBetween, PositionCollisionError } from './position.js';
import { slugify, SLUG_PATTERN } from './slug.js';
import { workspaceRoleAtLeast, wouldRemoveLastAdmin } from './roles.js';

describe('position', () => {
  it('erzeugt sortierbare Schlüssel zwischen zwei Nachbarn', () => {
    const a = keyBetween(null, null);
    const c = keyBetween(a, null);
    const b = keyBetween(a, c);
    expect([c, a, b].map((p, i) => ({ id: String(i), position: p })).sort(byPosition).map((x) => x.position)).toEqual([a, b, c]);
  });
  it('meldet Kollisionen statt still falsch zu sortieren', () => {
    expect(() => keyBetween('a1', 'a0')).toThrow(PositionCollisionError);
  });
});

describe('slugify', () => {
  it('schreibt Umlaute aus und erfüllt das Muster', () => {
    expect(slugify('natec Landesverband Baden-Württemberg')).toBe('natec-landesverband-baden-wuerttemberg');
    expect(SLUG_PATTERN.test(slugify('  Größe & Maß!  '))).toBe(true);
    expect(slugify('***')).toBe('workspace');
  });
});

describe('roles', () => {
  const members = [
    { userId: 'a', role: 'admin' as const, suspended: false },
    { userId: 'b', role: 'member' as const, suspended: false },
  ];
  it('vergleicht Rollen', () => {
    expect(workspaceRoleAtLeast('admin', 'member')).toBe(true);
    expect(workspaceRoleAtLeast('member', 'admin')).toBe(false);
    expect(workspaceRoleAtLeast(null, 'member')).toBe(false);
    expect(workspaceRoleAtLeast('guest', 'member')).toBe(false);
    expect(workspaceRoleAtLeast('guest', 'guest')).toBe(true);
  });
  it('verhindert, dass die letzte Administration verschwindet', () => {
    expect(wouldRemoveLastAdmin(members, { userId: 'a', role: 'member' })).toBe(true);
    expect(wouldRemoveLastAdmin(members, { userId: 'a', suspended: true })).toBe(true);
    expect(wouldRemoveLastAdmin(members, { userId: 'a', removed: true })).toBe(true);
    expect(wouldRemoveLastAdmin(members, { userId: 'b', removed: true })).toBe(false);
    expect(wouldRemoveLastAdmin([...members, { userId: 'c', role: 'admin', suspended: false }], { userId: 'a', removed: true })).toBe(false);
  });
});

import { isPlausibleDay } from './dates.js';
import { splitTitles } from './tasks.js';

describe('dates', () => {
  it('prüft Kalendertage streng', () => {
    expect(isPlausibleDay('2026-10-26')).toBe(true);
    expect(isPlausibleDay('2026-02-29')).toBe(false);
    expect(isPlausibleDay('2028-02-29')).toBe(true);
    expect(isPlausibleDay('0202-01-01')).toBe(false);
    expect(isPlausibleDay('2026-13-01')).toBe(false);
    expect(isPlausibleDay('26.10.2026')).toBe(false);
  });
});

describe('splitTitles', () => {
  it('zerlegt eingefügten Text in Aufgaben', () => {
    expect(splitTitles('- Raum buchen\n\n* Flyer drucken\n1. Presse einladen\n[ ] Catering\n  Nachbereitung  ')).toEqual([
      'Raum buchen',
      'Flyer drucken',
      'Presse einladen',
      'Catering',
      'Nachbereitung',
    ]);
  });
});

import { addDays, addMonths, dueState, nextOccurrence, quickDays } from './dates.js';

describe('Termine', () => {
  it('rechnet Tage über Monats- und Jahresgrenzen und Sommerzeit', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('Schnellwahl: nächster Montag ist nie heute', () => {
    expect(quickDays('2026-10-26')).toEqual({ today: '2026-10-26', tomorrow: '2026-10-27', nextMonday: '2026-11-02', inOneWeek: '2026-11-02' }); // Montag
    expect(quickDays('2026-10-31').nextMonday).toBe('2026-11-02'); // Samstag
    expect(quickDays('2026-11-01').nextMonday).toBe('2026-11-02'); // Sonntag
  });
  it('ordnet Termine ein', () => {
    expect(dueState('2026-10-25', '2026-10-26')).toBe('overdue');
    expect(dueState('2026-10-26', '2026-10-26')).toBe('today');
    expect(dueState('2026-11-01', '2026-10-26')).toBe('soon');
    expect(dueState('2026-11-02', '2026-10-26')).toBe('later');
  });
});

import { formatBytes, mentionsIn, splitText } from './collab.js';

describe('Zusammenarbeit', () => {
  it('erkennt Erwähnungen einmalig', () => {
    expect(mentionsIn('Hallo <@a1> und <@b_2>, <@a1>!')).toEqual(['a1', 'b_2']);
  });
  it('zerlegt Text sicher in Text, Erwähnung und Link (ohne Satzzeichen am Ende)', () => {
    expect(splitText('Siehe https://example.org/x. Danke <@u1>')).toEqual([
      { kind: 'text', text: 'Siehe ' },
      { kind: 'link', href: 'https://example.org/x' },
      { kind: 'text', text: '. Danke ' },
      { kind: 'mention', userId: 'u1' },
    ]);
    expect(splitText('<script>javascript:alert(1)</script>')).toEqual([{ kind: 'text', text: '<script>javascript:alert(1)</script>' }]);
  });
  it('Größen lesbar', () => {
    expect([formatBytes(70), formatBytes(2048), formatBytes(5 * 1024 * 1024)]).toEqual(['70 B', '2,0 KB', '5,0 MB']);
  });
});

describe('Wiederholung (P19)', () => {
  it('keeps the third Wednesday and last weekday across month lengths, years and intervals', () => {
    const rule = { unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 3, occurrence: 3 } } as const;
    expect(nextOccurrence('2026-12-16', rule)).toBe('2027-01-20');
    expect(nextOccurrence('2027-01-20', rule)).toBe('2027-02-17');
    expect(nextOccurrence('2027-02-17', rule)).toBe('2027-03-17');
    expect(nextOccurrence('2027-01-20', { ...rule, interval: 2 })).toBe('2027-03-17');
    const lastFriday = { ...rule, monthWeek: { weekday: 5, occurrence: 'last' } } as const;
    expect(nextOccurrence('2027-01-29', lastFriday)).toBe('2027-02-26');
    expect(nextOccurrence('2027-02-26', lastFriday)).toBe('2027-03-26');
    expect(nextOccurrence('2028-01-28', lastFriday)).toBe('2028-02-25');
  });
  it('Monate kappen am Monatsende, Jahre über Schaltjahre', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(nextOccurrence('2028-02-29', { unit: 'year', interval: 1, basis: 'due' })).toBe('2029-02-28');
  });
  it('Tage und Wochen', () => {
    expect(nextOccurrence('2026-12-30', { unit: 'day', interval: 3, basis: 'due' })).toBe('2027-01-02');
    expect(nextOccurrence('2026-10-27', { unit: 'week', interval: 2, basis: 'done' })).toBe('2026-11-10');
  });
});

import { deriveProjectKey, parseTaskKey, uniqueProjectKey } from './tasks.js';

describe('P25: Aufgaben-Schlüssel', () => {
  it('Kürzel aus dem Namen', () => {
    expect(deriveProjectKey('Sommercamp')).toBe('SOMM');
    expect(deriveProjectKey('Kurse')).toBe('KURS');
    expect(deriveProjectKey('Mitgliederversammlung 2026')).toBe('MITG');
    expect(deriveProjectKey('Tag der offenen Tür')).toBe('TDOT');
    expect(deriveProjectKey('Öffentlichkeitsarbeit')).toBe('OEFF');
    expect(deriveProjectKey('2026 Planung')).toBe('P2026');
    expect(deriveProjectKey('X')).toBe('XRJ');
    expect(deriveProjectKey('!!!')).toBe('PRJ');
    expect(uniqueProjectKey('SOMM', new Set(['SOMM', 'SOMM2']))).toBe('SOMM3');
    expect(uniqueProjectKey('ABCDEF', new Set(['ABCDEF']))).toBe('ABCDE2');
  });
  it('Schlüssel lesen; im Text nur bekannte Kürzel verlinken', () => {
    expect(parseTaskKey(' kurs-42 ')).toEqual({ key: 'KURS', number: 42 });
    expect(parseTaskKey('KURS42')).toBeNull();
    expect(splitText('Siehe KURS-42 und ISO-9001, nicht XKURS-4', new Set(['KURS']))).toEqual([
      { kind: 'text', text: 'Siehe ' },
      { kind: 'task', key: 'KURS-42' },
      { kind: 'text', text: ' und ISO-9001, nicht XKURS-4' },
    ]);
    expect(splitText('KURS-1 <@u1>', new Set(['KURS']))).toEqual([{ kind: 'task', key: 'KURS-1' }, { kind: 'text', text: ' ' }, { kind: 'mention', userId: 'u1' }]);
  });
});

describe('Vorlagen G05: Stichtage und Werktage', () => {
  it('Werktage überspringen Wochenenden, vorwärts und rückwärts', () => {
    expect(addWorkdays('2026-10-30', 1)).toBe('2026-11-02'); // Freitag + 1 Werktag = Montag
    expect(addWorkdays('2026-11-02', -1)).toBe('2026-10-30'); // Montag − 1 = Freitag
    expect(addWorkdays('2026-10-31', 1)).toBe('2026-11-02'); // Samstag + 1 = Montag
    expect(addWorkdays('2026-11-04', -5)).toBe('2026-10-28');
    expect(addWorkdays('2026-11-04', 0)).toBe('2026-11-04');
  });
  it('Kalendertage über Monats- und Jahreswechsel, Sommerzeit ohne Verschiebung', () => {
    expect(fromAnchor('2027-01-05', -30, 'days')).toBe('2026-12-06');
    expect(fromAnchor('2026-12-31', 5, 'days')).toBe('2027-01-05');
    expect(fromAnchor('2026-03-29', -1, 'days')).toBe('2026-03-28'); // Umstellung auf Sommerzeit
    expect(fromAnchor('2026-10-26', -1, 'days')).toBe('2026-10-25');
    expect(fromAnchor('2027-01-04', -3, 'workdays')).toBe('2026-12-30'); // ohne Feiertagskalender: Neujahr zählt als Werktag
  });
});

describe('Termine: Ortszeit und Zeitumstellung (W3)', () => {
  it('normale Uhrzeit, Winter und Sommer', () => {
    expect(zonedToUtc('2026-01-15', '10:00', 'Europe/Berlin')).toEqual({ kind: 'ok', at: new Date('2026-01-15T09:00:00Z') });
    expect(zonedToUtc('2026-07-15', '10:00', 'Europe/Berlin')).toEqual({ kind: 'ok', at: new Date('2026-07-15T08:00:00Z') });
    expect(utcToZoned('2026-07-15T08:00:00Z', 'Europe/Berlin')).toEqual({ day: '2026-07-15', time: '10:00' });
    expect(utcToZoned('2026-07-15T08:00:00Z', 'America/New_York')).toEqual({ day: '2026-07-15', time: '04:00' });
  });
  it('Frühjahr: 02:30 gibt es nicht; Herbst: 02:30 gibt es zweimal', () => {
    expect(zonedToUtc('2026-03-29', '02:30', 'Europe/Berlin')).toEqual({ kind: 'gap' });
    expect(zonedToUtc('2026-10-25', '02:30', 'Europe/Berlin')).toEqual({ kind: 'ambiguous', earlier: new Date('2026-10-25T00:30:00Z'), later: new Date('2026-10-25T01:30:00Z') });
    expect(zonedToUtc('2026-10-25', '03:30', 'Europe/Berlin')).toEqual({ kind: 'ok', at: new Date('2026-10-25T02:30:00Z') });
  });
  it('Mitternacht und Zonen ohne Umstellung', () => {
    expect(zonedToUtc('2026-12-31', '00:00', 'Asia/Tokyo')).toEqual({ kind: 'ok', at: new Date('2026-12-30T15:00:00Z') });
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mond/Basis')).toBe(false);
  });
});

describe('Terminserien (ADR 0079)', () => {
  it('wöchentlich bis zu einem Tag, monatlich ohne Abdriften, höchstens 60', async () => {
    const { seriesDays } = await import('./dates.js');
    expect(seriesDays('2027-03-02', { unit: 'week', interval: 1, until: '2027-03-23' })).toEqual(['2027-03-02', '2027-03-09', '2027-03-16', '2027-03-23']);
    expect(seriesDays('2027-01-31', { unit: 'month', interval: 1, count: 4 })).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    // ADR 0240: 2. Mittwoch im Monat (Digilog) und letzter Freitag
    expect(seriesDays('2026-12-09', { unit: 'month', interval: 1, count: 4, by: 'nth' })).toEqual(['2026-12-09', '2027-01-13', '2027-02-10', '2027-03-10']);
    expect(seriesDays('2027-01-29', { unit: 'month', interval: 1, count: 3, by: 'last' })).toEqual(['2027-01-29', '2027-02-26', '2027-03-26']);
    expect(seriesDays('2027-01-04', { unit: 'month', interval: 2, count: 3, by: 'nth' })).toEqual(['2027-01-04', '2027-03-01', '2027-05-03']);
    const { monthlyOptions } = await import('./dates.js');
    expect(monthlyOptions('2026-12-09')).toEqual(['day', 'nth']);
    expect(monthlyOptions('2027-01-29')).toEqual(['day', 'last']);
    expect(monthlyOptions('2026-12-30')).toEqual(['day', 'last']);
    expect(monthlyOptions('2027-02-22')).toEqual(['day', 'nth', 'last']);
    expect(seriesDays('2027-01-01', { unit: 'day', interval: 1, count: 500 })).toHaveLength(60);
    expect(seriesDays('2027-01-01', { unit: 'month', interval: 1 }).at(-1)).toBe('2029-01-01');
  });
});

import { conditionProblem, shownFieldKeys } from './forms.js';
describe('bedingte Formularfelder (ADR 0092)', () => {
  const fields = [
    { key: 'art', kind: 'choice', options: ['Privat', 'Firma'] },
    { key: 'firma', kind: 'text', showIf: { key: 'art', values: ['Firma'] } },
    { key: 'rechnung', kind: 'check', showIf: { key: 'art', values: ['Firma'] } },
    { key: 'ust', kind: 'text', showIf: { key: 'rechnung', values: ['true'] } },
    { key: 'name', kind: 'text' },
  ];
  it('zeigt abhängig von früheren Antworten, auch in Ketten', () => {
    expect([...shownFieldKeys(fields, {})]).toEqual(['art', 'name']);
    expect([...shownFieldKeys(fields, { art: 'Firma' })]).toEqual(['art', 'firma', 'rechnung', 'name']);
    expect([...shownFieldKeys(fields, { art: 'Firma', rechnung: true })]).toContain('ust');
    // steuerndes Feld ausgeblendet → abhängiges auch, selbst wenn eine alte Antwort mitkommt
    expect([...shownFieldKeys(fields, { art: 'Privat', rechnung: true })]).toEqual(['art', 'name']);
  });
  it('prüft die Struktur', () => {
    expect(conditionProblem(fields)).toBeNull();
    expect(conditionProblem([{ key: 'a', kind: 'text', showIf: { key: 'b', values: ['x'] } }, { key: 'b', kind: 'check' }])).toMatch(/davor/);
    expect(conditionProblem([{ key: 'a', kind: 'text' }, { key: 'b', kind: 'text', showIf: { key: 'a', values: ['x'] } }])).toMatch(/Auswahl/);
    expect(conditionProblem([{ key: 'a', kind: 'choice', options: ['x'] }, { key: 'b', kind: 'text', showIf: { key: 'a', values: ['y'] } }])).toMatch(/nicht hat/);
  });
});

import { nextEditionName } from './series.js';
describe('Projektserien (ADR 0093)', () => {
  it('Namensvorschlag', () => {
    expect(nextEditionName('Sommerfest 2026', 3)).toBe('Sommerfest 2027');
    expect(nextEditionName('Messe 2025/2026', 2)).toBe('Messe 2025/2027');
    expect(nextEditionName('Kinderuni', 2)).toBe('Kinderuni (Ausgabe 2)');
    expect(nextEditionName('Kinderuni (Ausgabe 2)', 3)).toBe('Kinderuni (Ausgabe 3)');
  });
});

import { contrastRatio, normalizeColor, readableAsText, readableOn, toHex } from './colors.js';
describe('Farbwerte (ADR 0134)', () => {
  it('normalisiert Palette und HEX, lehnt anderes ab', () => {
    expect(normalizeColor('teal')).toBe('teal');
    expect(normalizeColor(' #146b62 ')).toBe('#146B62');
    expect(normalizeColor('146b62')).toBe('#146B62');
    for (const bad of ['#14b6', '#GG0000', 'red;', 'url(x)', 'rgb(1,2,3)', 'Teal', '', null]) expect(normalizeColor(bad as string)).toBeNull();
  });
  it('bestimmt lesbare Schrift und Kontrast', () => {
    expect(readableOn('#FFFFFF')).toBe('#000000');
    expect(readableOn('#000000')).toBe('#FFFFFF');
    expect(readableOn('#FFF9C4')).toBe('#000000');
    expect(readableOn('#146B62')).toBe('#FFFFFF');
    expect(Math.round(contrastRatio('#000000', '#FFFFFF'))).toBe(21);
    expect(readableAsText('#FFF9C4', '#FFFFFF')).toBe(false);
    expect(toHex('blue')).toBe('#2563EB');
  });
});

describe('ADR 0231: Online-Teilnahme', () => {
  it('erkennt Konferenzdienste und lehnt Nicht-Links ab', () => {
    expect(meetingLink('https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d')?.provider).toBe('Microsoft Teams');
    expect(meetingLink('https://us02web.zoom.us/j/123')?.provider).toBe('Zoom');
    expect(meetingLink('https://meet.google.com/abc-defg-hij')?.provider).toBe('Google Meet');
    expect(meetingLink('https://meet.jit.si/vorstand')?.provider).toBe('Jitsi');
    expect(meetingLink('https://www.example.org/raum')).toEqual({ provider: 'example.org', known: false, host: 'example.org' });
    expect(onlineUrl('Geschäftsstelle, Raum 2')).toBeNull();
    expect(onlineUrl('javascript:alert(1)')).toBeNull();
    expect(onlineUrl('https://a.b/c d')).toBeNull();
  });
});
