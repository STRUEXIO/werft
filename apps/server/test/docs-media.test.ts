import { describe, expect, it } from 'vitest';
import { generateJSON } from '@tiptap/html/server';
import { docExtensions, jsonToHtml, jsonToMarkdown, jsonToState, sanitize, stateToJson } from '../src/modules/docs/richtext.js';
import { byteRange, matchesVideo } from '../src/modules/docs/assets.js';
import { strToU8, zipSync } from 'fflate';

const src = '/api/doc-assets/11111111-1111-4111-8111-111111111111';

describe('Medien in Notizen', () => {
  it('behält alte Bilder und alle Darstellungen über Yjs, HTML und erneutes Einlesen', () => {
    for (const type of ['image', 'video']) for (const display of ['full', 'wide', 'card']) {
      const original = { type: 'doc', content: [{ type, attrs: { src, alt: 'Beispiel', display } }] };
      const saved = stateToJson(jsonToState(original));
      expect(saved.content![0]).toMatchObject(original.content[0]!);
      const html = jsonToHtml(saved);
      expect(html).toContain(`data-display="${display}"`);
      const parsed = generateJSON(html, docExtensions);
      expect(parsed.content).toHaveLength(1);
      expect(parsed.content![0]).toMatchObject(original.content[0]!);
    }
    expect(stateToJson(jsonToState({ type: 'doc', content: [{ type: 'image', attrs: { src } }] })).content![0]!.attrs?.display).toBe('full');
  });

  it('entfernt externe Medien und normalisiert manipulierte Darstellungswerte', () => {
    expect(sanitize({ type: 'video', attrs: { src: 'https://example.test/track.mp4' } })).toEqual({ type: 'paragraph' });
    expect(sanitize({ type: 'video', attrs: { src, display: 'width:9999px', autoplay: true } }).attrs).toEqual({ src, display: 'full', alt: null, title: null });
    expect(jsonToMarkdown({ type: 'doc', content: [{ type: 'video', attrs: { src, alt: 'Demo' } }] }, 'Meeting')).toContain(`[Video: Demo](${src})`);
  });

  it('erkennt erlaubte Videocontainer statt nur dem MIME-Typ zu vertrauen', () => {
    expect(matchesVideo('video/mp4', Buffer.from('000000186674797069736f6d', 'hex'))).toBe(true);
    expect(matchesVideo('video/webm', Buffer.from('1a45dfa300007765626d', 'hex'))).toBe(true);
    expect(matchesVideo('video/mp4', Buffer.from('<script>bad</script>'))).toBe(false);
    expect(matchesVideo('video/webm', Buffer.from('1a45dfa300006d6174726f736b61', 'hex'))).toBe(false);
  });

  it('berechnet Teilabrufe, offene Enden und Suffixe; ungültige Bereiche liefern 416', () => {
    expect(byteRange(undefined, 100)).toBeUndefined();
    expect(byteRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(byteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
    expect(byteRange('bytes=0-500', 100)).toEqual({ start: 0, end: 99 });
    for (const value of ['bytes=100-', 'bytes=20-10', 'bytes=-0', 'bytes=-', 'bytes=0-1,3-4', 'bytes=9007199254740993-']) expect(byteRange(value, 100)).toBeNull();
  });

  it('übernimmt Videodatei und Darstellung aus dem Werft-Paket und prüft dessen Dateityp', async () => {
    const { parseUpload } = await import('../src/modules/docs/package.js');
    const id = src.split('/').pop()!;
    const json = { type: 'doc', content: [{ type: 'video', attrs: { src, alt: 'Demo', display: 'card' } }] };
    const manifest = { format: 'werft-wiki', formatVersion: 1, packageId: 'medientest', pages: [{ id: 'page', title: 'Meeting', parentId: null, md: 'page.md', json: 'page.json' }], assets: [{ id, file: 'bilder/demo.mp4', mime: 'video/mp4' }] };
    const pack = (video: Uint8Array) => zipSync({ 'werft-wiki.json': strToU8(JSON.stringify(manifest)), 'page.json': strToU8(JSON.stringify(json)), 'bilder/demo.mp4': video });
    const parsed = await parseUpload(pack(Buffer.from('000000186674797069736f6d', 'hex')), 'meeting.zip');
    expect(parsed.images.get('bilder/demo.mp4')?.mime).toBe('video/mp4');
    expect(parsed.pages[0]!.json.content![0]).toMatchObject({ type: 'video', attrs: { display: 'card', src: 'pkg:bilder/demo.mp4' } });
    await expect(parseUpload(pack(Buffer.from('<html>kein Video</html>')), 'meeting.zip')).rejects.toThrow('Ungültige Mediendatei');
  });
});
