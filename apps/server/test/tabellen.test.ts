import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

/**
 * ADR 0128 (Nachprüfung 0.111 U05): Tabellen verlässlich – Spaltenbreiten, Ausrichtung und Hervorhebung überstehen
 * Yjs, das gespeicherte HTML trägt den scrollenden Rahmen (die Tabelle selbst bleibt volle Breite), lange Wörter und
 * leere Zellen gehen nicht verloren.
 */
describe('Tabellen in Notizen', () => {
  it('Breite, Ausrichtung, Hervorhebung, Kopfzeile, leere Zelle – Rundweg und HTML', async () => {
    const rt = await import('../src/modules/docs/richtext.js');
    const cell = (text: string, attrs: Record<string, unknown> = {}, type = 'tableCell') => ({ type, attrs, content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] });
    const json = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [cell('Posten', { colwidth: [220] }, 'tableHeader'), cell('Betrag', { align: 'right' }, 'tableHeader')] },
            { type: 'tableRow', content: [cell('Donaudampfschifffahrtsgesellschaftskapitänsmütze', { colwidth: [220], highlight: true }), cell('', { align: 'right' })] },
          ],
        },
      ],
    };
    const doc = new Y.Doc();
    Y.applyUpdate(doc, rt.jsonToState(json));
    const back = rt.docToJson(doc);
    const rows = back.content![0]!.content!;
    expect(rows[0]!.content![0]!.attrs).toMatchObject({ colwidth: [220] });
    expect(rows[0]!.content![1]!.attrs).toMatchObject({ align: 'right' });
    expect(rows[1]!.content![0]!.attrs).toMatchObject({ highlight: true });
    const html = rt.jsonToHtml(back);
    expect(html).toMatch(/^<div class="tableWrapper"><table/);
    expect(html).toContain('data-highlight');
    expect(html).toContain('text-align: right');
    expect(html).toContain('<col style="width: 220px');
    expect(rt.jsonToText(back)).toContain('Donaudampfschifffahrtsgesellschaftskapitänsmütze');
    // Word und Markdown kommen mit leeren Zellen zurecht
    expect(rt.jsonToMarkdown(back, 'Kosten')).toContain('| Posten | Betrag |');
    expect((await rt.jsonToDocx(back, 'Kosten', async () => null)).length).toBeGreaterThan(1000);
  });
});
