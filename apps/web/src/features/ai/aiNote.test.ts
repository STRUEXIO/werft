import { describe, expect, it } from 'vitest';
import { summaryBlocks } from './AiNote.js';

describe('Notiz zusammenfassen (ADR 0369)', () => {
  it('Absätze und Stichpunkte werden zu Blöcken', () => {
    expect(summaryBlocks('Worum es geht.\n\nNächste Schritte\n- Flyer drucken\n• Stand bauen\n\nEnde.')).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'Worum es geht.' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Nächste Schritte' }] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Flyer drucken' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Stand bauen' }] }] },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'Ende.' }] },
    ]);
  });
});
