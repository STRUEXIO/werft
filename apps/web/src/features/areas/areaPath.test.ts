import { describe, expect, it } from 'vitest';
import type { AreaDto } from '@werft/contracts';
import { areaChain, pathText, relativeChain, shortPath } from './areaPath.js';

const areas = [
  { id: 'v', parentId: null, name: 'Vorstand' },
  { id: 's', parentId: 'v', name: 'Sitzungen' },
  { id: 'j', parentId: 's', name: '2026' },
  { id: 'q', parentId: 'j', name: 'Q1' },
  { id: 'x', parentId: null, name: 'Technik' },
] as AreaDto[];

describe('Weg nach Hause (ADR 0232)', () => {
  it('Kette vom obersten Bereich bis zum Inhalt', () => {
    expect(pathText(areaChain(areas, 'j'))).toBe('Vorstand › Sitzungen › 2026');
    expect(areaChain(areas, null)).toEqual([]);
    expect(areaChain(areas, 'weg')).toEqual([]);
  });
  it('Pfad relativ zum gewählten Bereich, leer im Bereich selbst', () => {
    expect(pathText(relativeChain(areas, 'j', 'v'))).toBe('Sitzungen › 2026');
    expect(pathText(relativeChain(areas, 'j', 's'))).toBe('2026');
    expect(relativeChain(areas, 'j', 'j')).toEqual([]);
    // anderer Ast: voller Pfad
    expect(pathText(relativeChain(areas, 'j', 'x'))).toBe('Vorstand › Sitzungen › 2026');
  });
  it('lange Pfade in der Mitte gekürzt', () => {
    expect(shortPath(['Sitzungen', '2026'])).toEqual(['Sitzungen', '2026']);
    expect(shortPath(['Sitzungen', '2026', 'Q1'])).toEqual(['Sitzungen', '…', 'Q1']);
  });
  it('Zyklen in kaputten Daten enden', () => {
    const loop = [{ id: 'a', parentId: 'b', name: 'A' }, { id: 'b', parentId: 'a', name: 'B' }] as AreaDto[];
    expect(areaChain(loop, 'a').length).toBe(2);
  });
});
