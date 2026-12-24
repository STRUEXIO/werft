import { describe, expect, it } from 'vitest';
import type { MessengerMessageDto } from '@werft/contracts';
import { waitingForKi } from './PrivateChat.js';

const msg = (id: string, body: string, o: Partial<MessengerMessageDto> = {}): MessengerMessageDto => ({ id, conversationId: 'c', seq: 1, authorId: 'a', body, replyTo: null, files: [], reactions: [], createdAt: '2027-01-01T10:00:00Z', editedAt: null, deleted: false, version: 1, ...o });
const now = Date.parse('2027-01-01T10:01:00Z');

describe('@KI waiting indicator (ADR 0323)', () => {
  it('waits for a fresh question without answer', () => {
    expect(waitingForKi([msg('1', 'Hallo'), msg('2', '@KI wo ist das?')], now)).toBe(true);
    expect(waitingForKi([msg('2', '@KI wo ist das?'), msg('3', 'Steht in [1].', { bot: 'assistant', authorId: null, replyTo: { id: '2', authorId: 'a', body: '' } })], now)).toBe(false);
  });
  it('ignores old questions, unsent ones and words like @KIosk', () => {
    expect(waitingForKi([msg('2', '@KI wo?')], now + 10 * 60_000)).toBe(false);
    expect(waitingForKi([msg('2', '@KI wo?', { version: 0 })], now)).toBe(false);
    expect(waitingForKi([msg('2', 'Treffen am @KIosk')], now)).toBe(false);
  });
});
