import { describe, expect, it } from 'vitest';
import { asksKi, waitingForKiIn } from './kiMention.js';

describe('@AI recognize and wait for the answer (ADR 0327)', () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  it('recognizes @AI as a word or a mention', () => {
    expect(asksKi('<@ki> hilf')).toBe(true);
    expect(asksKi('Frage an @KI: was fehlt?')).toBe(true);
    expect(asksKi('per Mail an @KIRA')).toBe(false);
  });
  it('Waits for the last unanswered question of the last three minutes', () => {
    const q = { id: 'q', body: '@KI was gibt es Neues?', createdAt: at(10) };
    expect(waitingForKiIn([q], now)).toBe(true);
    expect(waitingForKiIn([q, { id: 'a', body: 'Nichts.', createdAt: at(5), bot: 'assistant', questionId: 'q' }], now)).toBe(false);
    expect(waitingForKiIn([{ ...q, createdAt: at(200) }], now)).toBe(false);
    expect(waitingForKiIn([{ ...q, id: 'tmp-1' }], now)).toBe(false);
  });
});
