import { describe, expect, it } from 'vitest';
import type { AssistantMessageDto } from '@werft/contracts';
import { answerNoteText, answerNoteTitle } from './AssistantChat.js';

const hit = (n: number, title: string) => ({ n, workspaceName: 'Beispielverein', hit: { title } }) as unknown as AssistantMessageDto['sources'][number];

describe('Assistant response as a note (0.371.6)', () => {
  it('Title: first heading, otherwise the question (abbreviated)', () => {
    expect(answerNoteTitle('Vorspann\n\n## **Offene Punkte** booking.MINT\n\nText', 'egal', new Date())).toBe('Offene Punkte booking.MINT');
    expect(answerNoteTitle('Nur Text', 'Kannst du mir ein Dokument erstellen?', new Date())).toBe('Kannst du mir ein Dokument erstellen?');
    expect(answerNoteTitle('Nur Text', 'x'.repeat(100), new Date())).toHaveLength(80);
  });

  it('cited sources come to the end as a list, not cited not cited', () => {
    const m = { id: 'a', role: 'assistant', text: 'Sicherheit zuerst [2].', createdAt: '', sources: [hit(1, 'Kurzfassung'), hit(2, 'Audit verein.example')] } as AssistantMessageDto;
    expect(answerNoteText(m)).toBe('Sicherheit zuerst [2].\n\n**Quellen**\n\n- [2] Audit verein.example');
  });
});
