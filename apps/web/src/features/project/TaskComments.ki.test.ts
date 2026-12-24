import { describe, expect, it } from 'vitest';
import type { CommentDto } from '@werft/contracts';
import { waitingForKi } from './TaskComments.js';

const c = (id: string, body: string, o: Partial<CommentDto> = {}): CommentDto => ({ id, projectId: 'p', taskId: 't', authorId: 'a', body, reactions: [], createdAt: '2027-01-01T10:00:00Z', editedAt: null, version: 1, ...o });
const now = Date.parse('2027-01-01T10:01:00Z');

describe('@KI in comments – waiting (ADR 0324)', () => {
  it('waits for a mention (picked or typed) without answer', () => {
    expect(waitingForKi([c('1', '<@ki> was fehlt?')], now)).toBe(true);
    expect(waitingForKi([c('1', '@KI was fehlt?')], now)).toBe(true);
    expect(waitingForKi([c('1', '<@ki> was fehlt?'), c('2', 'Strom.', { bot: 'assistant', authorId: null, questionId: '1' })], now)).toBe(false);
  });
  it('not for old, unsent or unrelated comments', () => {
    expect(waitingForKi([c('1', '<@ki> was fehlt?')], now + 600_000)).toBe(false);
    expect(waitingForKi([c('tmp-1', '<@ki> was fehlt?')], now)).toBe(false);
    expect(waitingForKi([c('1', 'Treffen am @KIosk')], now)).toBe(false);
  });
});
