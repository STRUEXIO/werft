import { describe, expect, it } from 'vitest';
import type { PollDto } from '@werft/contracts';
import { pollStats } from './PollInsights.js';

const opt = (id: string, yes: number | null, maybe: number | null = 0) => ({ id, label: id, when: null, yes, maybe, no: 0 });
const poll = (id: string, o: Partial<PollDto> = {}): PollDto => ({
  id, projectId: 'p', areaId: null, kind: 'choice', title: id, description: null, multiple: false, allowMaybe: true, hideVotes: false, deadline: null, state: 'open', resultOptionId: null, eventId: null, createdBy: null,
  createdAt: '2027-01-01T00:00:00Z', closedAt: null, version: 1, options: [opt('a', 0), opt('b', 0)], votes: [], mine: null, voters: 0, manage: false, canVote: true, link: null, ...o,
});

describe('poll insights (ADR 0321)', () => {
  const today = '2027-03-10';
  it('counts what waits for me, by deadline; answered, closed and expired polls do not wait', () => {
    const s = pollStats([
      poll('ohne Frist'),
      poll('bald', { deadline: '2027-03-12' }),
      poll('beantwortet', { deadline: '2027-03-11', mine: { userId: 'me', answers: {}, comment: null, updatedAt: '' } as never }),
      poll('vorbei', { deadline: '2027-03-01', canVote: false, manage: true }),
      poll('zu', { state: 'closed', voters: 4 }),
      poll('gast', { canVote: false }),
    ], today);
    expect(s.waiting.map((p) => p.id)).toEqual(['bald', 'ohne Frist']);
    expect(s.next?.id).toBe('beantwortet');
    expect(s.inDays).toBe(1);
    expect([s.running, s.expired, s.closed, s.answers]).toEqual([4, 1, 1, 4]);
    expect(s.toClose.map((p) => p.id)).toEqual(['vorbei']);
  });

  it('names the leading option only when answers are visible and there are any', () => {
    expect(pollStats([poll('x', { deadline: '2027-03-15', options: [opt('a', 1), opt('b', 3)] })], today).front?.id).toBe('b');
    expect(pollStats([poll('x', { deadline: '2027-03-15', options: [opt('a', null, null), opt('b', null, null)] })], today).front).toBeNull();
    expect(pollStats([poll('x', { deadline: '2027-03-15' })], today).front).toBeNull();
  });
});
