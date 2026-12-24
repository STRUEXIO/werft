import { requestContext } from '../src/platform/request.js';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { pageMetadataSchema, createPageInput, updatePageInput } from '@werft/contracts';
import { templateContent, withNoteMetadata } from '../src/modules/docs/noteMetadata.js';
import { jsonToMarkdown, jsonToState, stateToJson } from '../src/modules/docs/richtext.js';
import { parseUpload } from '../src/modules/docs/package.js';

it('Checks real calendar dates and limited tags; blank details and partial changes are allowed', () => {
  expect(pageMetadataSchema.parse({ noteDate: null, tags: [' Team ', 'team', 'Plan'] })).toEqual({ noteDate: null, tags: ['team', 'Plan'] });
  for (const noteDate of ['2026-02-30', '05.11.2026', '']) expect(pageMetadataSchema.safeParse({ noteDate, tags: [] }).success).toBe(false);
  for (const tags of [Array(13).fill('x'), [' '], ['x'.repeat(51)]]) expect(pageMetadataSchema.safeParse({ noteDate: null, tags }).success).toBe(false);
  expect(createPageInput.safeParse({ opId: '1'.repeat(32), template: 'unknown' }).success).toBe(false);
  expect(updatePageInput.safeParse({ opId: '1'.repeat(32), expectedVersion: 1, patch: { tags: [] } }).success).toBe(true);
});

it.each([
  ['en', 'Preparation', 'Question'],
  ['de', 'Vorbereitung', 'Fragestellung'],
] as const)('preserves %s template headings and keeps exported metadata out of the editable content', (lang, meeting, decision) => {
  requestContext.run({ method: 'GET', path: '/', lang }, () => {
    for (const kind of ['meeting', 'decision'] as const) {
      const json = templateContent(kind);
      const restored = stateToJson(Buffer.from(jsonToState(json)));
      expect(jsonToMarkdown(restored, 'Title')).toContain(kind === 'meeting' ? meeting : decision);
      const exported = jsonToMarkdown(withNoteMetadata(json, { noteDate: '2026-11-05', tags: ['Team'] }), 'Title');
      expect(exported).toContain('Notizdatum: 05.11.2026');
      expect(exported).toContain('Tags: Team');
      expect(JSON.stringify(json)).not.toContain('Notizdatum');
    }
  });
});

it('Package import retains metadata after Markdown edits without duplicating it in the document', async () => {
  const json = templateContent('meeting');
  const metadata = { noteDate: '2026-11-05', tags: ['Team', 'a*b'] };
  const md = jsonToMarkdown(withNoteMetadata(json, metadata), 'Jour fixe');
  const manifest = { format: 'werft-wiki', formatVersion: 1, packageId: 'test', pages: [{ id: 'p', title: 'Jour fixe', parentId: null, md: 'page.md', json: 'page.json', mdHash: createHash('sha256').update(md).digest('hex'), ...metadata }], assets: [] };
  for (const edited of [false, true]) {
    const zip = zipSync({ 'werft-wiki.json': strToU8(JSON.stringify(manifest)), 'page.md': strToU8(md + (edited ? '\nNew discussion\n' : '')), 'page.json': strToU8(JSON.stringify(json)) });
    const parsed = await parseUpload(zip, 'notes.zip');
    expect(parsed.pages[0]).toMatchObject(metadata);
    expect(JSON.stringify(parsed.pages[0]!.json)).not.toContain('Notizdatum');
    expect(JSON.stringify(parsed.pages[0]!.json).includes('New discussion')).toBe(edited);
  }
});
