import { describe, expect, it } from 'vitest';
import type { CustomFieldDto } from '@werft/contracts';
import { fieldText, personIds } from './fieldView.js';
import { similarName } from './Fields.js';

const field = (x: Partial<CustomFieldDto>): CustomFieldDto => ({ id: 'f', name: 'Hosts', kind: 'person', options: [], position: 'a', version: 1, listIds: null, ...x }) as CustomFieldDto;
const members = [{ userId: 'u1', name: 'Ana Admin' }] as never;

describe('Custom fields (ADR 0239)', () => {
  it('Multiple people as a list of names – members and people without an account', () => {
    const f = field({ source: 'both', multiple: true });
    expect(personIds(['u1', 'c1'])).toEqual(['u1', 'c1']);
    expect(personIds('u1')).toEqual(['u1']);
    expect(personIds(undefined)).toEqual([]);
    expect(fieldText(f, ['u1', 'c1'], members, new Map([['c1', 'Lena Brandt']]))).toBe('Ana Admin, Lena Brandt');
    expect(fieldText(f, ['c2'], members)).toBe('Person ohne Konto');
  });

  it('Date as "Date · Title", unknown neutral', () => {
    const f = field({ kind: 'event', name: 'Digilog-Termin' });
    expect(fieldText(f, 'e1', [], undefined, new Map([['e1', '10.03.2027 · Digilog März']]))).toBe('10.03.2027 · Digilog März');
    expect(fieldText(f, 'e2', [])).toBe('Termin (nicht sichtbar)');
  });

  it('Duplicates note: similar names without title, accents and capital/case letters', () => {
    expect(similarName('Dr. Lena Brandt', 'lena brandt')).toBe(true);
    expect(similarName('Lena Brandt', 'Brandt')).toBe(true);
    expect(similarName('René Müller', 'rene')).toBe(true);
    expect(similarName('Lena Brandt', 'Max Muster')).toBe(false);
    expect(similarName('Lena Brandt', 'Le')).toBe(false);
  });
});
