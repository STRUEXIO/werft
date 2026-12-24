import { describe, expect, it } from 'vitest';
import { findSameTitle, sameTitle, titleWords } from './titleMatch.js';

describe('Aufgabentitel vergleichen (ADR 0369)', () => {
  it('Wörter ohne Füllwörter, Umlaute und Endungen', () => {
    expect(titleWords('Zelte und Planen für das Camp besorgen')).toEqual(['zelt', 'plan', 'camp', 'besorg']);
    expect(titleWords('Getränke')).toEqual(['getrank']);
  });

  it('gleich formuliert, andere Reihenfolge, Ein- und Mehrzahl', () => {
    expect(sameTitle('Busse buchen', 'Busse buchen')).toBe(true);
    expect(sameTitle('Bus buchen', 'Busse buchen')).toBe(true);
    expect(sameTitle('Zelte und Planen besorgen', 'Planen und Zelte besorgen')).toBe(true);
    expect(sameTitle('Anmeldung prüfen.', 'ANMELDUNG PRÜFEN')).toBe(true);
    expect(sameTitle('Stände buchen', 'Stand buchen')).toBe(true);
    expect(sameTitle('Busse buchen', 'Busse für den Ausflug buchen')).toBe(true);
  });

  it('nicht gleich: anderes Thema, nur ein gemeinsames Wort, Umschreibung', () => {
    expect(sameTitle('Busse buchen', 'Hotel buchen')).toBe(false);
    expect(sameTitle('Getränke', 'Getränke kalt stellen und Gläser spülen')).toBe(false);
    expect(sameTitle('Busse buchen', 'Reisebus reservieren')).toBe(false);
    expect(sameTitle('Einladung an Eltern schreiben', 'Einladung an Presse schreiben und Fotos auswählen')).toBe(false);
  });

  it('offene Aufgaben vor erledigten', () => {
    const list = [
      { id: 'a', title: 'Busse buchen', done: true },
      { id: 'b', title: 'Busse buchen', done: false },
    ];
    expect(findSameTitle('Bus buchen', list)?.id).toBe('b');
    expect(findSameTitle('Bus buchen', [list[0]!])?.id).toBe('a');
    expect(findSameTitle('Hotel buchen', list)).toBeNull();
  });
});
