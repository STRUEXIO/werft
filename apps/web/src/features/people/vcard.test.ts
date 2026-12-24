import { describe, expect, it } from 'vitest';
import type { ContactDto } from '@werft/contracts';
import { vcardOf } from './PeopleCards.js';
import { relDay } from '../schedule/EventCards.js';

/** ADR 0250: vCard-Export der Personen und Abstand zu heute auf Terminkarten */
const base: ContactDto = { id: 'c1', projectId: 'p1', areaId: null, name: 'Kim Anna Berger', email: 'kim@werft.test', phone: '+49 30 123', organization: 'Werft; Nord', functionLabel: 'Referentin', note: 'Zeile 1\nZeile 2', mobile: '0170 1', website: 'https://kim.test', address: 'Hafenweg 1\n20457 Hamburg', extraLabel: 'Signal', extraValue: '@kim', photoUrl: null, registrations: 0, sourceIntakeId: null, createdAt: '', updatedAt: '', version: 1 } as unknown as ContactDto;

describe('vCard', () => {
  it('enthält Name, Wege und maskiert Sonderzeichen', () => {
    const v = vcardOf(base);
    expect(v.startsWith('BEGIN:VCARD\r\nVERSION:4.0\r\n')).toBe(true);
    expect(v).toContain('N:Berger;Kim Anna;;;');
    expect(v).toContain('ORG:Werft\\; Nord');
    expect(v).toContain('TEL;TYPE=cell:0170 1');
    expect(v).toContain('NOTE:Zeile 1\\nZeile 2');
    expect(v).toContain('NOTE:Signal: @kim');
    expect(v.endsWith('END:VCARD')).toBe(true);
    expect(v.split('\r\n').every((l) => l.length <= 75)).toBe(true);
  });
  it('faltet lange Zeilen (Foto) nach RFC 6350', () => {
    const v = vcardOf(base, `data:image/webp;base64,${'A'.repeat(300)}`);
    const lines = v.split('\r\n');
    expect(lines.some((l) => l.startsWith('PHOTO:data:image/webp;base64,'))).toBe(true);
    expect(lines.filter((l) => l.startsWith(' ')).length).toBeGreaterThan(2);
  });
});

describe('relDay', () => {
  it('heute, morgen, in n Tagen, vor n Tagen, läuft', () => {
    expect(relDay('2026-11-30', '2026-11-30')).toMatch(/heute|today/);
    expect(relDay('2026-12-01', '2026-11-30')).toMatch(/morgen|tomorrow/);
    expect(relDay('2026-12-05', '2026-11-30')).toMatch(/5/);
    expect(relDay('2026-11-27', '2026-11-30')).toMatch(/3/);
    expect(relDay('2026-11-28', '2026-11-30', '2026-12-02')).toMatch(/läuft|ongoing/);
    expect(relDay(null, '2026-11-30')).toBeNull();
  });
});
