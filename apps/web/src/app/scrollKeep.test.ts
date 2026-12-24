import { describe, expect, it } from 'vitest';
import { keepsScroll } from './scrollKeep';

const at = (pathname: string, search: Record<string, unknown> = {}) => ({ pathname, search });

describe('keepsScroll (ADR 0376)', () => {
  it('Aufgabe öffnen, wechseln und schließen hält die Liste', () => {
    expect(keepsScroll(at('/p/1', { ansicht: 'liste' }), at('/p/1', { ansicht: 'liste', aufgabe: 'a' }))).toBe(true);
    expect(keepsScroll(at('/p/1', { aufgabe: 'a' }), at('/p/1', { aufgabe: 'b', aufgabenbereich: 'zeit' }))).toBe(true);
    expect(keepsScroll(at('/p/1', { aufgabe: 'a' }), at('/p/1'))).toBe(true);
    expect(keepsScroll(at('/p/1/dateien', { ordner: 'x' }), at('/p/1/dateien', { ordner: 'x', datei: 'f' }))).toBe(true);
  });
  it('anderer Bereich, andere Ansicht oder Filter: wie bisher nach oben', () => {
    expect(keepsScroll(at('/p/1'), at('/p/1/dateien'))).toBe(false);
    expect(keepsScroll(at('/p/1', { ansicht: 'liste' }), at('/p/1', { ansicht: 'board' }))).toBe(false);
    expect(keepsScroll(at('/p/1/dateien', { ordner: 'x' }), at('/p/1/dateien', { ordner: 'y', datei: 'f' }))).toBe(false);
    expect(keepsScroll(at('/p/1'), at('/p/1'))).toBe(false);
  });
});
