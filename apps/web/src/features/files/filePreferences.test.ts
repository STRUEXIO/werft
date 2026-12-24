import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SORT, entryFilters, rememberedFilters, rememberedSort, rememberFilters, rememberSort } from './filePreferences.js';

const entries = new Map<string, unknown>();
vi.mock('../../platform/storage.js', () => ({ storage: {
  get: (key: string) => entries.get(key),
  set: (key: string, value: unknown) => { entries.set(key, JSON.parse(JSON.stringify(value))); return true; },
  remove: (key: string) => entries.delete(key),
} }));
beforeEach(() => entries.clear());

describe('Letzte Datei-Ansicht', () => {
  it('merkt Darstellung und alle Filter getrennt je Konto, Projekt und Gast-Sicht', () => {
    const filters = { layout: 'raster' as const, suche: 'Vertrag', umfang: 'projekt' as const, typ: 'pdf', datum: 'created' as const, von: '2026-01-01', bis: '2026-12-31', person: 'u1', offen: '1' as const, abnahme: 'pending' as const, neu: '1' as const, tag: 'tag-id', tagmodus: 'alle' as const };
    rememberFilters('p1', 'u1', filters);
    expect(rememberedFilters('p1', 'u1')).toEqual(filters);
    expect(rememberedFilters('p2', 'u1')).toEqual({});
    expect(rememberedFilters('p1', 'u2')).toEqual({});
    expect(rememberedFilters('p1', 'u1:guest:g1')).toEqual({});
    rememberFilters('p1', 'u1', {});
    expect(rememberedFilters('p1', 'u1')).toEqual({});
  });
  it('gibt URL-Einstellungen Vorrang, ohne alte Filter hineinzumischen', () => {
    const saved = { layout: 'raster' as const, typ: 'image', suche: 'Logo' };
    expect(entryFilters({}, saved, 'ablage')).toEqual(saved);
    expect(entryFilters({ ordner: 'folder', datei: 'file' }, saved, 'ablage')).toEqual({});
    expect(entryFilters({ ordner: 'folder' }, saved, 'ablage')).toEqual({});
    expect(entryFilters({ datei: 'file' }, saved, 'ablage')).toEqual({});
    expect(entryFilters({ typ: 'pdf' }, saved, 'ablage')).toEqual({ typ: 'pdf' });
    expect(entryFilters({}, saved, 'papierkorb')).toEqual({});
    expect(entryFilters({}, saved, 'aufgaben')).toEqual({});
  });
  it('übernimmt alte Sortierung einmal und merkt auch die Standardsortierung ausdrücklich', () => {
    entries.set('werft.files.sort.p1', { key: 'size', dir: 'desc' });
    expect(rememberedSort('p1', 'u1')).toEqual({ key: 'size', dir: 'desc' });
    expect(rememberedSort('p1', 'u2')).toEqual(DEFAULT_SORT);
    rememberSort('p1', 'u1', DEFAULT_SORT);
    expect(rememberedSort('p1', 'u1')).toEqual(DEFAULT_SORT);
    expect(rememberedSort('p2', 'u1')).toEqual(DEFAULT_SORT);
  });
  it('ignoriert beschädigte oder fachfremde gespeicherte Werte', () => {
    entries.set('werft.files.filters.u1.p1', { layout: 'unbekannt', typ: 123 });
    entries.set('werft.files.sort.u1.p1', { sort: 'hacker', dir: 'asc' });
    expect(rememberedFilters('p1', 'u1')).toEqual({});
    expect(rememberedSort('p1', 'u1')).toEqual(DEFAULT_SORT);
    entries.set('werft.files.filters.u1.p1', { layout: 'raster', ordner: 'anderer-ordner' });
    expect(rememberedFilters('p1', 'u1')).toEqual({});
  });
});
