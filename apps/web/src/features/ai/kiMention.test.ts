import { describe, expect, it } from 'vitest';
import { asksKi, waitingForKiIn } from './kiMention.js';

describe('@KI erkennen und auf die Antwort warten (ADR 0327)', () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  it('erkennt @KI als Wort oder als Erwähnung', () => {
    expect(asksKi('<@ki> hilf')).toBe(true);
    expect(asksKi('Frage an @KI: was fehlt?')).toBe(true);
    expect(asksKi('per Mail an @KIRA')).toBe(false);
  });
  it('wartet nur auf die letzte unbeantwortete Frage der letzten drei Minuten', () => {
    const q = { id: 'q', body: '@KI was gibt es Neues?', createdAt: at(10) };
    expect(waitingForKiIn([q], now)).toBe(true);
    expect(waitingForKiIn([q, { id: 'a', body: 'Nichts.', createdAt: at(5), bot: 'assistant', questionId: 'q' }], now)).toBe(false);
    expect(waitingForKiIn([{ ...q, createdAt: at(200) }], now)).toBe(false);
    expect(waitingForKiIn([{ ...q, id: 'tmp-1' }], now)).toBe(false);
  });
});
