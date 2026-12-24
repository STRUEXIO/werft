import { describe, expect, it } from 'vitest';
import type { AssistantMessageDto } from '@werft/contracts';
import { answerNoteText, answerNoteTitle } from './AssistantChat.js';

const hit = (n: number, title: string) => ({ n, workspaceName: 'natec', hit: { title } }) as unknown as AssistantMessageDto['sources'][number];

describe('Assistenten-Antwort als Notiz (0.371.6)', () => {
  it('Titel: erste Überschrift, sonst die Frage (gekürzt)', () => {
    expect(answerNoteTitle('Vorspann\n\n## **Offene Punkte** booking.MINT\n\nText', 'egal', new Date())).toBe('Offene Punkte booking.MINT');
    expect(answerNoteTitle('Nur Text', 'Kannst du mir ein Dokument erstellen?', new Date())).toBe('Kannst du mir ein Dokument erstellen?');
    expect(answerNoteTitle('Nur Text', 'x'.repeat(100), new Date())).toHaveLength(80);
  });

  it('zitierte Quellen kommen als Liste ans Ende, nicht zitierte nicht', () => {
    const m = { id: 'a', role: 'assistant', text: 'Sicherheit zuerst [2].', createdAt: '', sources: [hit(1, 'Kurzfassung'), hit(2, 'Audit booking-mint.de')] } as AssistantMessageDto;
    expect(answerNoteText(m)).toBe('Sicherheit zuerst [2].\n\n**Quellen**\n\n- [2] Audit booking-mint.de');
  });
});
