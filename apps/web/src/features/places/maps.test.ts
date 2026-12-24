import { describe, expect, it } from 'vitest';
import { isWebAddress, mapUrl, placeAddress } from './maps.js';

describe('Location (ADR 0350)', () => {
  const site = { address: 'Lindenstraße 12, 69412 Eberbach' };
  it('Room or area without house number leads to the address of the project', () => {
    expect(placeAddress('Baustelle', site)).toBe(site.address);
    expect(placeAddress('Juryraum', site)).toBe(site.address);
    expect(placeAddress('Hauptstraße 3, Mosbach', site)).toBe('Hauptstraße 3, Mosbach');
    expect(placeAddress('Gut Wiesenhof', null)).toBe('Gut Wiesenhof');
    expect(placeAddress('https://meet.example/abc', site)).toBeNull();
    expect(placeAddress('  ', site)).toBeNull();
  });
  it('Card link encodes the address', () => {
    expect(mapUrl('Lindenstraße 12, Eberbach')).toBe('https://www.openstreetmap.org/search?query=Lindenstra%C3%9Fe%2012%2C%20Eberbach');
    expect(isWebAddress('www.example.org')).toBe(true);
  });
});
