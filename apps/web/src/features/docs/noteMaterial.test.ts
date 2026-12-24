import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import { docExtensions } from './extensions.js';
import { materialOf } from './NoteMaterial.js';

const P = '11111111-1111-4111-8111-111111111111';
const F = '22222222-2222-4222-8222-222222222222';
const E = '33333333-3333-4333-8333-333333333333';
const T = '44444444-4444-4444-8444-444444444444';
const S = '55555555-5555-4555-8555-555555555555';
const link = (text: string, href: string) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] });
const h = (text: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] });

describe('ADR 0226: Material einer Notiz', () => {
  it('liest Einbettungen, Werft-Links und Seitenverweise in Textreihenfolge mit Abschnitt; gleiche Inhalte einmal', () => {
    const schema = getSchema(docExtensions());
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        { type: 'werftEmbed', attrs: { kind: 'event', ref: E, filter: 'open' } },
        h('TOP 1 Haushalt'),
        { type: 'werftEmbed', attrs: { kind: 'file', ref: F, filter: 'open' } },
        { type: 'paragraph', content: [link('Haushaltsplan', `/p/${P}/dateien?datei=${F}`), { type: 'text', text: ' und ' }, link('Kassenprüfung', `/p/${P}?aufgabe=${T}`)] },
        h('TOP 2 Sonstiges'),
        { type: 'paragraph', content: [{ type: 'werftPageLink', attrs: { pageId: S } }, { type: 'text', text: ' ' }, link('extern', 'https://example.org'), { type: 'text', text: ' ' }, link('Termin', `/p/${P}/termine?termin=${E}`)] },
        { type: 'werftEmbed', attrs: { kind: 'budget', ref: null, filter: 'open' } },
      ],
    });
    const items = materialOf(doc);
    expect(items.map((i) => `${i.kind}:${i.heading ?? '-'}:${i.count}`)).toEqual(['event:-:2', 'file:TOP 1 Haushalt:2', 'task:TOP 1 Haushalt:1', 'page:TOP 2 Sonstiges:1']);
    expect(items.find((i) => i.kind === 'file')!.text).toBe('Haushaltsplan');
    expect(items.find((i) => i.kind === 'event')!.embed).toBe(true);
  });
});
