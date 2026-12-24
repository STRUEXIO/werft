import { describe, expect, it } from 'vitest';
import { endOf } from './applyAction.js';

describe('AI suggestion: event end (ADR 0325)', () => {
  it('adds the duration, also across midnight and month ends', () => {
    expect(endOf('2027-02-10', '08:30', 240)).toEqual({ endDay: '2027-02-10', endTime: '12:30' });
    expect(endOf('2027-02-28', '23:30', 60)).toEqual({ endDay: '2027-03-01', endTime: '00:30' });
  });
});

describe('AI suggestion in topics and the chat (ADR 0328)', () => {
  it('links new items to the topic, in the chat to nothing, and records the outcome at the right place', async () => {
    const { vi } = await import('vitest');
    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    vi.resetModules();
    vi.doMock('../../platform/api.js', () => {
      const rec = (method: string) => async (path: string, body?: Record<string, unknown>) => {
        calls.push({ method, path, body });
        return { id: 'new-task', title: String(body?.title ?? ''), version: 1 };
      };
      return { api: { get: rec('GET'), post: rec('POST'), put: rec('PUT'), patch: rec('PATCH') }, newOpId: () => 'op', newUuid: () => 'uuid' };
    });
    const { applyActionTo } = await import('./applyAction.js');
    const action = { id: 'a1', type: 'task' as const, state: 'open' as const, title: 'Akku laden', due: null, assigneeId: null, assigneeName: null };
    await applyActionTo({ projectId: 'p', anchor: { kind: 'topic', id: 't' }, settlePath: '/api/talk-posts/x/actions' }, action);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/projects/p/tasks', 'PUT /api/projects/p/links', 'PATCH /api/talk-posts/x/actions/a1']);
    expect(calls[0]!.body).not.toHaveProperty('listId');
    expect(calls[1]!.body).toMatchObject({ from: { kind: 'topic', id: 't' }, to: { kind: 'task', id: 'new-task' } });
    calls.length = 0;
    await applyActionTo({ projectId: 'p', anchor: null, settlePath: '/api/talk-messages/m/actions' }, action);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/projects/p/tasks', 'PATCH /api/talk-messages/m/actions/a1']);
    vi.doUnmock('../../platform/api.js');
  });
});

describe('Agenda times (ADR 0329)', () => {
  it('counts on from the start, nothing without a start time', async () => {
    const { agendaTimes } = await import('./AiAgenda.js');
    expect(agendaTimes('09:30', [10, 20, null])).toEqual(['09:30', '09:40', '10:00']);
    expect(agendaTimes(null, [10])).toEqual([null]);
    expect(agendaTimes('23:50', [20, 10])).toEqual(['23:50', null]);
  });
});
