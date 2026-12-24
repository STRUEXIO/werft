import { describe, expect, it } from 'vitest';
import { SYMBOL_IDS } from '@werft/domain';
import { SYMBOL_COUNT } from './symbolData.js';
import { canonicalSymbol, findSymbols } from './symbolSearch.js';

describe('Vollständige Lucide-Auswahl',()=>{
  it('zeigt jedes Motiv einmal und erhält gespeicherte Alias-Kennungen',()=>{
    const all=findSymbols('');
    expect(all.length).toBe(SYMBOL_COUNT);
    expect(all.length).toBeGreaterThan(1600);
    expect(new Set(all).size).toBe(all.length);
    expect(SYMBOL_IDS).toContain('home');
    expect(canonicalSymbol('home')).toBe('house');
    expect(all).not.toContain('home');
    expect(all.every(id=>SYMBOL_IDS.includes(id))).toBe(true);
  });
  it('findet deutsche Begriffe, Umlaute und originale Lucide-Namen',()=>{
    expect(findSymbols('Krone')).toContain('crown');
    expect(findSymbols('Fahrrad')).toContain('bike');
    expect(findSymbols('gebaude')).toContain('building');
    expect(findSymbols('Pfeil links')).toContain('arrow-left');
    expect(findSymbols('arrow-big-left')).toContain('arrow-big-left');
    expect(findSymbols('home')).toContain('house');
    expect(findSymbols('kein-solches-symbol-xyz')).toEqual([]);
  });
});
