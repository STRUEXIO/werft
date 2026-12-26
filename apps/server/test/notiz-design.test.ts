import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { brandLogo, jsonToDocx } from '../src/modules/docs/richtext.js';

/** 0.309: notes in the corporate design – colour for title/headings, logo in the header, footer with page numbers */
describe('Branded notes', () => {
  // 1×1 PNG
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const doc = { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Besprochen' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }] };

  it('Logo only from png/jpeg', () => {
    expect(brandLogo(png)?.type).toBe('png');
    expect(brandLogo('data:image/webp;base64,AAAA')).toBeNull();
    expect(brandLogo(null)).toBeNull();
  });

  it('Word file with color, logo and footer', async () => {
    const buf = await jsonToDocx(doc, 'Vorstandssitzung', async () => null, undefined, { color: '#0e7490', logo: brandLogo(png), footer: 'Beispielverein · Stand 10.12.2026' });
    const files = unzipSync(new Uint8Array(buf));
    const styles = strFromU8(files['word/styles.xml']!);
    expect(styles).toContain('0E7490');
    const footer = Object.keys(files).filter((k) => /word\/footer\d*\.xml/.test(k)).map((k) => strFromU8(files[k]!)).join('');
    expect(footer).toContain('Beispielverein · Stand 10.12.2026');
    expect(footer).toContain('PAGE');
    const header = Object.keys(files).filter((k) => /word\/header\d*\.xml/.test(k)).map((k) => strFromU8(files[k]!)).join('');
    expect(header).toContain('<pic:pic');
    expect(Object.keys(files).some((k) => k.startsWith('word/media/'))).toBe(true);
  });

  it('without design as before', async () => {
    const files = unzipSync(new Uint8Array(await jsonToDocx(doc, 'X', async () => null)));
    expect(Object.keys(files).some((k) => /word\/footer\d*\.xml/.test(k))).toBe(false);
  });
});
