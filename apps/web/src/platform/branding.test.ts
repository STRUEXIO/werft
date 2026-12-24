import { describe, expect, it } from 'vitest';
import { contrast, readableOn } from './branding.js';

describe('Kontrast (AF27)', () => {
  it('rechnet nach WCAG', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#c2410c', '#ffffff')).toBeGreaterThan(4.5);
  });
  it('schlägt eine lesbare Variante vor, die der Farbe nahe bleibt', () => {
    const light = readableOn('#fde047', '#ffffff');
    expect(contrast(light, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(light).not.toBe('#000000');
    expect(readableOn('#c2410c', '#ffffff')).toBe('#c2410c');
    expect(contrast(readableOn('#1e3a8a', '#09090b'), '#09090b')).toBeGreaterThanOrEqual(4.5);
  });
});
