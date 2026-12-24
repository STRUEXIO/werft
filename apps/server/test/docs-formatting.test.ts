import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { generateJSON } from '@tiptap/html/server';
import { strFromU8, unzipSync, strToU8, zipSync } from 'fflate';
import { CALLOUTS } from '../src/modules/docs/calloutSchema.js';
import { TEXT_HIGHLIGHTS } from '../src/modules/docs/textHighlightSchema.js';
import { TEXT_COLORS } from '../src/modules/docs/textColorSchema.js';
import { docExtensions, jsonToDocx, jsonToHtml, jsonToMarkdown, jsonToState, jsonToText, sanitize, stateToJson } from '../src/modules/docs/richtext.js';

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const note = { type: 'doc', content: [{ type: 'werftCallout', attrs: { kind: 'question' }, content: [paragraph('Wer übernimmt die Vorbereitung?'), { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('Material prüfen')] }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Wichtig', marks: [{ type: 'textHighlight', attrs: { color: 'yellow' } }, { type: 'bold' }, { type: 'textColor', attrs: { color: 'blue' } }] }] }] }] };

describe('Hinweisboxen und Textfarben', () => {
  it('verwendet für Browser und Server exakt dieselben Erweiterungen', () => {
    for (const file of ['calloutSchema.ts', 'textHighlightSchema.ts', 'textColorSchema.ts']) {
      const server = readFileSync(new URL(`../src/modules/docs/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      const web = readFileSync(new URL(`../../web/src/features/docs/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      expect(web).toBe(server);
    }
  });

  it('erhält alle Boxarten, Listen und kombinierte Marken über Yjs und HTML-Rückimport ohne doppelte Typbeschriftung', () => {
    for (const kind of Object.keys(CALLOUTS)) {
      const input = structuredClone(note);
      input.content[0]!.attrs.kind = kind;
      const saved = stateToJson(jsonToState(input));
      expect(saved).toMatchObject(input);
      const parsed = generateJSON(jsonToHtml(saved), docExtensions);
      expect(parsed).toMatchObject(input);
      expect(jsonToText(parsed)).toBe('Wer übernimmt die Vorbereitung?\nMaterial prüfen\nWichtig');
    }
    for (const color of Object.keys(TEXT_HIGHLIGHTS)) {
      const input = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: color, marks: [{ type: 'textHighlight', attrs: { color } }] }] }] };
      expect(generateJSON(jsonToHtml(stateToJson(jsonToState(input))), docExtensions)).toMatchObject(input);
    }
    for (const color of Object.keys(TEXT_COLORS)) {
      const input = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: color, marks: [{ type: 'textColor', attrs: { color } }] }] }] };
      expect(generateJSON(jsonToHtml(stateToJson(jsonToState(input))), docExtensions)).toMatchObject(input);
    }
  });

  it('normalisiert manipulierte Typen und Farben und erhält den Inhalt', () => {
    const bad = { type: 'doc', content: [{ type: 'werftCallout', attrs: { kind: '__proto__', style: 'position:fixed' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bleibt erhalten', marks: [{ type: 'textHighlight', attrs: { color: 'url(https://evil.test)' } }, { type: 'textColor', attrs: { color: 'constructor' } }] }] }] }] };
    const safe = sanitize(bad);
    expect(safe.content![0]!.attrs).toEqual({ kind: 'info' });
    expect(safe.content![0]!.content![0]!.content![0]!.marks).toEqual([{ type: 'textHighlight', attrs: { color: 'yellow' } }]);
    expect(jsonToHtml(safe)).not.toMatch(/evil|position:fixed|__proto__/);
    expect(jsonToText(generateJSON('<div data-werft-callout data-kind="unknown"><p>Unverändert</p></div>', docExtensions))).toBe('Unverändert');
  });

  it('exportiert Boxinhalt und Farben nach Word und Markdown; Werft-Pakete erhalten die Struktur', async () => {
    const saved = stateToJson(jsonToState(note));
    const markdown = jsonToMarkdown(saved, 'Besprechung');
    expect(markdown).toContain('> **Frage**');
    expect(markdown).toContain('> - Material prüfen');
    expect(markdown).toContain('data-highlight-color="yellow"');
    expect(markdown).toContain('data-text-color="blue"');
    expect(markdown.indexOf('<mark')).toBeLessThan(markdown.indexOf('<span data-text-color'));
    const { markdownToJson, parseUpload } = await import('../src/modules/docs/package.js');
    const imported = markdownToJson(markdown, () => {});
    expect(jsonToHtml(imported)).toContain('data-text-color="blue"');
    expect(jsonToHtml(imported)).toContain('data-highlight-color="yellow"');
    const buffer = await jsonToDocx(saved, 'Besprechung', async () => null);
    const xml = strFromU8(unzipSync(buffer)['word/document.xml']!);
    for (const text of ['Frage', 'Wer übernimmt die Vorbereitung?', 'Material prüfen', 'Wichtig']) expect(xml).toContain(text);
    expect(xml).toContain('w:fill="faf5ff"');
    expect(xml).toContain('w:fill="fef08a"');
    expect(xml).toContain('w:color w:val="1e40af"');
    const nested = { type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: saved.content }] }] }] };
    const nestedXml = strFromU8(unzipSync(await jsonToDocx(nested, 'Box in Tabelle', async () => null))['word/document.xml']!);
    expect(nestedXml).toContain('Frage');
    expect(nestedXml).toContain('Material prüfen');
    expect(nestedXml).toContain('w:fill="faf5ff"');
    const manifest = { format: 'werft-wiki', formatVersion: 1, packageId: 'formatierung', pages: [{ id: 'page', title: 'Besprechung', parentId: null, md: 'page.md', json: 'page.json' }], assets: [] };
    const pack = zipSync({ 'werft-wiki.json': strToU8(JSON.stringify(manifest)), 'page.json': strToU8(JSON.stringify(saved)) });
    const parsed = await parseUpload(pack, 'besprechung.zip');
    expect(parsed.pages[0]!.json).toMatchObject(saved);
  });
});
