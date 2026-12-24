import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.301.0 (ADR 0308): voting through a link without an account */
dbDescribe('Polls: link without account', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ws: string;
  let lead: { cookie: string; id: string }, member: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const pub = () => client(app);
  async function poll(extra: Record<string, unknown> = {}) {
    const ids = [randomUUID(), randomUUID()];
    const body = { opId: op(), id: randomUUID(), kind: 'dates', title: 'Elternabend', options: ids.map((id, i) => ({ id, when: { allDay: true, startDay: `2027-03-0${i + 1}` } })), ...extra };
    const r = await as(lead).post(`/api/projects/${pid}/polls`, body);
    expect(r.status).toBe(201);
    return { id: body.id, ids, version: r.data.version as number };
  }
  async function link(id: string, version: number, on = true, renew = false) {
    const r = await as(lead).post(`/api/projects/${pid}/polls/${id}/link`, { opId: op(), expectedVersion: version, on, renew });
    return r;
  }
  const tokenOf = (path: string) => path.split('/abstimmung/')[1]!;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    ws = s.workspaceId;
    lead = await inviteNewUser(app, admin, ws, 'lead@werft.test');
    member = await inviteNewUser(app, admin, ws, 'member@werft.test');
    pid = (await as(lead).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Schulprojekt' })).data.id;
    const p = (await as(lead).get(`/api/projects/${pid}`)).data;
    await as(lead).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['polls'] } });
    await as(lead).post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id, role: 'member' });
  });

  it('only those who manage switch the link on; the public page shows no names; votes count everywhere', async () => {
    const p = await poll();
    expect((await as(member).post(`/api/projects/${pid}/polls/${p.id}/link`, { opId: op(), expectedVersion: p.version, on: true })).status).toBe(403);
    const on = await link(p.id, p.version);
    expect(on.status).toBe(200);
    expect(on.data.link).toMatch(/^\/abstimmung\/[A-Za-z0-9_-]{24}$/);
    expect((await as(member).get(`/api/projects/${pid}/polls/${p.id}`)).data.link).toBeNull();
    const token = tokenOf(on.data.link);
    expect((await as(member).put(`/api/projects/${pid}/polls/${p.id}/vote`, { opId: op(), answers: { [p.ids[0]!]: 'yes' } })).status).toBe(200);

    const page = await pub().get(`/api/a/${token}`);
    expect(page.status).toBe(200);
    expect(page.data).toMatchObject({ title: 'Elternabend', kind: 'dates', voters: 1, canVote: true });
    expect(JSON.stringify(page.data)).not.toContain('member@werft.test');
    expect(page.data.votes).toBeUndefined();

    const v = await pub().put(`/api/a/${token}/vote`, { name: '  Frau   Keller ', answers: { [p.ids[0]!]: 'yes', [p.ids[1]!]: 'maybe' }, comment: 'Abends gern' });
    expect(v.status).toBe(200);
    expect(v.data.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(v.data.mine).toMatchObject({ name: 'Frau Keller', answers: { [p.ids[0]!]: 'yes', [p.ids[1]!]: 'maybe' } });
    expect(v.data.poll.options[0].yes).toBe(2);

    const inside = (await as(lead).get(`/api/projects/${pid}/polls/${p.id}`)).data;
    expect(inside.voters).toBe(2);
    const linkVote = inside.votes.find((x: { userId: string | null }) => x.userId === null);
    expect(linkVote).toMatchObject({ name: 'Frau Keller', comment: 'Abends gern' });
    expect(linkVote.key).toBe(`link:${v.data.mine.voteId}`);

    // change with id + secret; wrong secret refused; own answer can be fetched again
    const me = { voteId: v.data.mine.voteId, secret: v.data.secret };
    expect((await pub().post(`/api/a/${token}/me`, me)).data.answers).toEqual({ [p.ids[0]!]: 'yes', [p.ids[1]!]: 'maybe' });
    expect((await pub().put(`/api/a/${token}/vote`, { name: 'Keller', answers: { [p.ids[1]!]: 'no' }, voteId: me.voteId, secret: 'x'.repeat(32) })).status).toBe(403);
    const changed = await pub().put(`/api/a/${token}/vote`, { name: 'Keller', answers: { [p.ids[1]!]: 'no' }, ...me });
    expect(changed.data).toMatchObject({ mine: { name: 'Keller', answers: { [p.ids[1]!]: 'no' } } });
    expect(changed.data.secret).toBeUndefined();
    // withdraw
    const gone = await pub().put(`/api/a/${token}/vote`, { name: 'Keller', answers: {}, ...me });
    expect(gone.data.mine).toBeNull();
    expect(gone.data.poll.voters).toBe(1);
    // honeypot: looks fine, stores nothing
    const bot = await pub().put(`/api/a/${token}/vote`, { name: 'Bot', answers: { [p.ids[0]!]: 'yes' }, website: 'http://spam.example' });
    expect(bot.status).toBe(200);
    expect(bot.data.poll.voters).toBe(1);
    expect((await pub().put(`/api/a/${token}/vote`, { name: 'Leer', answers: {} })).status).toBe(422);
    expect((await pub().put(`/api/a/${token}/vote`, { name: '', answers: { [p.ids[0]!]: 'yes' } })).status).toBe(400);
  });

  it('hidden answers stay hidden on the page; closing stops voting; renew and off end the old link', async () => {
    const p = await poll({ hideVotes: true });
    const on = await link(p.id, p.version);
    const token = tokenOf(on.data.link);
    expect((await pub().put(`/api/a/${token}/vote`, { name: 'A', answers: { [p.ids[0]!]: 'yes' } })).status).toBe(200);
    const page = (await pub().get(`/api/a/${token}`)).data;
    expect(page.options.every((o: { yes: number | null }) => o.yes === null)).toBe(true);
    expect(page.voters).toBe(1);
    const renewed = await link(p.id, on.data.version, true, true);
    const token2 = tokenOf(renewed.data.link);
    expect(token2).not.toBe(token);
    expect((await pub().get(`/api/a/${token}`)).status).toBe(404);
    const closed = await as(lead).post(`/api/projects/${pid}/polls/${p.id}/close`, { opId: op(), expectedVersion: renewed.data.version, resultOptionId: p.ids[0] });
    expect(closed.status).toBe(200);
    expect((await pub().get(`/api/a/${token2}`)).data).toMatchObject({ state: 'closed', canVote: false, resultOptionId: p.ids[0] });
    expect((await pub().get(`/api/a/${token2}`)).data.options[0].yes).toBe(1);
    expect((await pub().put(`/api/a/${token2}/vote`, { name: 'B', answers: { [p.ids[0]!]: 'yes' } })).status).toBe(422);
    const off = await link(p.id, closed.data.version, false);
    expect(off.data.link).toBeNull();
    expect((await pub().get(`/api/a/${token2}`)).status).toBe(404);
    // the answer given through the link stays after switching the link off
    expect(off.data.voters).toBe(1);
  });

  it('policy „share links“ off: no new link, existing links stop working', async () => {
    const p = await poll();
    const on = await link(p.id, p.version);
    const token = tokenOf(on.data.link);
    const pol = (await client(app, admin).get(`/api/workspaces/${ws}/policies`)).data;
    expect((await client(app, admin).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: pol.version, policies: { shareLinks: false } })).status).toBe(200);
    expect((await pub().get(`/api/a/${token}`)).status).toBe(404);
    const q = await poll();
    expect((await link(q.id, q.version)).status).toBe(403);
    expect((await pub().get('/api/a/kurz')).status).toBe(404);
  });
});
