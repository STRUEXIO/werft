import { describe, expect, it } from 'vitest';
import { docSchema } from '../docs/extensions.js';
import { docText } from './docText.js';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const cell = (type: 'tableCell' | 'tableHeader', ...texts: string[]) => ({ type, content: texts.map(p) });

describe('Notiztext für die KI mit Struktur (0.371.4)', () => {
  it('Tabellen bleiben Tabellen, Listen und Überschriften bleiben erkennbar', () => {
    const doc = docSchema().nodeFromJSON({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Befunde' }] },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [cell('tableHeader', 'Nr.'), cell('tableHeader', 'Lücke'), cell('tableHeader', 'Frist')] },
            { type: 'tableRow', content: [cell('tableCell', 'K1'), cell('tableCell', 'Link ohne Token', 'kritisch'), cell('tableCell', 'heute')] },
            { type: 'tableRow', content: [cell('tableCell', 'K2'), cell('tableCell', 'a|b'), cell('tableCell')] },
          ],
        },
        { type: 'orderedList', content: [{ type: 'listItem', content: [p('Logs prüfen'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('Export-Aufrufe')] }] }] }, { type: 'listItem', content: [p('Patchen')] }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('DEBUG aus')] }] },
      ],
    });
    expect(docText(doc)).toBe(
      [
        '## Befunde',
        '| Nr. | Lücke | Frist |\n| --- | --- | --- |\n| K1 | Link ohne Token / kritisch | heute |\n| K2 | a\\|b |  |',
        '1. Logs prüfen\n  - Export-Aufrufe\n2. Patchen',
        '- [x] DEBUG aus',
      ].join('\n\n'),
    );
  });

  it('Tabelle ohne Kopfzeile bekommt eine leere Kopfzeile, damit keine Zeile verschluckt wird', () => {
    const doc = docSchema().nodeFromJSON({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'a'), cell('tableCell', 'b')] }] }] });
    expect(docText(doc)).toBe('|  |  |\n| --- | --- |\n| a | b |');
  });
});
