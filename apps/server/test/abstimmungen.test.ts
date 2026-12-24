import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.300.0 (ADR 0307): polls and date finding – rights, answers, hidden answers, deadline, closing into an event */
dbDescribe('Polls', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let lead: { cookie: string; id: string }, member: { cookie: string; id: string }, guest: { cookie: string; id: string }, outsider: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const datesPoll = (extra: Record<string, unknown> = {}) => {
    const a = randomUUID(), b = randomUUID(), c = randomUUID();
    return {
      ids: [a, b, c],
      body: {
        opId: op(),
        id: randomUUID(),
        kind: 'dates',
        title: 'Vorbereitungstreffen',
        options: [
          { id: a, when: { allDay: false, startDay: '2027-02-04', startTime: '18:00', endTime: '20:00' } },
          { id: b, when: { allDay: false, startDay: '2027-02-05', startTime: '18:00', endTime: '20:00' }, label: 'online' },
          { id: c, when: { allDay: true, startDay: '2027-02-06' } },
        ],
        ...extra,
      },
    };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    lead = await inviteNewUser(app, s.cookie, s.workspaceId, 'lead@werft.test');
    member = await inviteNewUser(app, s.cookie, s.workspaceId, 'member@werft.test');
    guest = await inviteNewUser(app, s.cookie, s.workspaceId, 'guest@werft.test');
    outsider = await inviteNewUser(app, s.cookie, s.workspaceId, 'outsider@werft.test');
    pid = (await as(lead).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Spielemesse' })).data.id;
    const p = (await as(lead).get(`/api/projects/${pid}`)).data;
    await as(lead).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['polls', 'events'] } });
    for (const u of [member, guest]) expect((await as(lead).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id, role: 'member' })).status).toBeLessThan(300);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'comment', guestWhole: true }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, guest.id)));
  });

  it('members create, everyone with access votes, guests and outsiders do not create', async () => {
    const { ids, body } = datesPoll();
    const created = await as(member).post(`/api/projects/${pid}/polls`, body);
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({ kind: 'dates', state: 'open', allowMaybe: true, multiple: true, voters: 0, manage: true, canVote: true });
    expect(created.data.options.map((o: { id: string }) => o.id)).toEqual(ids);
    expect((await as(guest).post(`/api/projects/${pid}/polls`, datesPoll().body)).status).toBe(403);
    expect((await as(outsider).get(`/api/projects/${pid}/polls`)).status).toBe(404);

    const vote = (u: { cookie: string }, answers: Record<string, string>, comment?: string) => as(u).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers, ...(comment ? { comment } : {}) });
    expect((await vote(guest, { [ids[0]!]: 'yes', [ids[1]!]: 'maybe' }, 'Freitag wäre besser')).status).toBe(200);
    expect((await vote(lead, { [ids[0]!]: 'yes', [ids[2]!]: 'no' })).status).toBe(200);
    const again = await vote(lead, { [ids[0]!]: 'yes', [ids[1]!]: 'yes' });
    expect(again.data.mine.answers).toEqual({ [ids[0]!]: 'yes', [ids[1]!]: 'yes' });
    expect(again.data.options.map((o: { yes: number; maybe: number; no: number }) => [o.yes, o.maybe, o.no])).toEqual([[2, 0, 0], [1, 1, 0], [0, 0, 0]]);
    expect((await vote(guest, { [randomUUID()]: 'yes' })).status).toBe(422);
    // the guest sees the poll, but does not manage it
    const g = (await as(guest).get(`/api/projects/${pid}/polls`)).data;
    expect(g.canCreate).toBe(false);
    expect(g.items[0]).toMatchObject({ manage: false, canVote: true, voters: 2 });
    expect((await as(guest).post(`/api/projects/${pid}/polls/${body.id}/close`, { opId: op(), expectedVersion: 1, resultOptionId: null })).status).toBe(403);
    // withdrawing: empty answer without comment removes it
    expect((await vote(lead, {})).data.voters).toBe(1);
  });

  it('hidden answers: others see only their own until closed; the creator and the lead see everything', async () => {
    const { ids, body } = datesPoll({ hideVotes: true, allowMaybe: false });
    expect((await as(member).post(`/api/projects/${pid}/polls`, body)).status).toBe(201);
    expect((await as(guest).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [ids[0]!]: 'maybe' } })).status).toBe(422);
    expect((await as(guest).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [ids[0]!]: 'yes' } })).status).toBe(200);
    expect((await as(lead).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [ids[1]!]: 'yes' } })).status).toBe(200);
    const asGuest = (await as(guest).get(`/api/projects/${pid}/polls/${body.id}`)).data;
    expect(asGuest.votes).toEqual([]);
    expect(asGuest.options.every((o: { yes: number | null }) => o.yes === null)).toBe(true);
    expect(asGuest.mine.answers).toEqual({ [ids[0]!]: 'yes' });
    expect(asGuest.voters).toBe(2);
    expect((await as(member).get(`/api/projects/${pid}/polls/${body.id}`)).data.votes).toHaveLength(2);
    const v = (await as(member).get(`/api/projects/${pid}/polls/${body.id}`)).data.version;
    expect((await as(lead).post(`/api/projects/${pid}/polls/${body.id}/close`, { opId: op(), expectedVersion: v, resultOptionId: ids[0] })).status).toBe(200);
    expect((await as(guest).get(`/api/projects/${pid}/polls/${body.id}`)).data.votes).toHaveLength(2);
  });

  it('closing a date poll can create the event in the same step; closed polls take no answers; reopening keeps the event', async () => {
    const { ids, body } = datesPoll({ description: 'Raum 2' });
    expect((await as(member).post(`/api/projects/${pid}/polls`, body)).status).toBe(201);
    const eventId = randomUUID();
    const closed = await as(member).post(`/api/projects/${pid}/polls/${body.id}/close`, { opId: op(), expectedVersion: 1, resultOptionId: ids[1], createEvent: { id: eventId, title: 'Vorbereitungstreffen' } });
    expect(closed.status).toBe(200);
    expect(closed.data).toMatchObject({ state: 'closed', resultOptionId: ids[1], eventId, canVote: false });
    const ev = await as(member).get(`/api/events/${eventId}`);
    expect(ev.status).toBe(200);
    expect(ev.data).toMatchObject({ title: 'Vorbereitungstreffen', startDay: '2027-02-05', notes: 'Raum 2' });
    expect((await as(guest).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [ids[0]!]: 'yes' } })).status).toBe(422);
    const re = await as(member).post(`/api/projects/${pid}/polls/${body.id}/reopen`, { opId: op(), expectedVersion: closed.data.version });
    expect(re.data).toMatchObject({ state: 'open', resultOptionId: null, eventId: null });
    expect((await as(member).get(`/api/events/${eventId}`)).status).toBe(200);
    // a choice poll cannot become an event
    const choice = { opId: op(), id: randomUUID(), kind: 'choice', title: 'Motto', multiple: false, options: [{ id: randomUUID(), label: 'Spielend lernen' }, { id: randomUUID(), label: 'MINT erleben' }] };
    expect((await as(member).post(`/api/projects/${pid}/polls`, choice)).status).toBe(201);
    expect((await as(member).post(`/api/projects/${pid}/polls/${choice.id}/close`, { opId: op(), expectedVersion: 1, resultOptionId: choice.options[0]!.id, createEvent: { id: randomUUID(), title: 'x' } })).status).toBe(422);
  });

  it('choice: single answer enforced; deadline passed stops voting; edits keep answers of kept options', async () => {
    const o = [randomUUID(), randomUUID(), randomUUID()];
    const body = { opId: op(), id: randomUUID(), kind: 'choice', title: 'Motto', multiple: false, deadline: day(-1), options: o.map((id, i) => ({ id, label: `Motto ${i + 1}` })) };
    expect((await as(member).post(`/api/projects/${pid}/polls`, body)).status).toBe(201);
    expect((await as(guest).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [o[0]!]: 'yes' } })).status).toBe(422);
    const upd = await as(member).patch(`/api/projects/${pid}/polls/${body.id}`, { opId: op(), expectedVersion: 1, patch: { deadline: day(3) } });
    expect(upd.data.canVote).toBe(true);
    expect((await as(guest).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [o[0]!]: 'yes', [o[1]!]: 'yes' } })).status).toBe(422);
    expect((await as(guest).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [o[1]!]: 'yes' } })).status).toBe(200);
    expect((await as(lead).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [o[2]!]: 'yes' } })).status).toBe(200);
    // drop option 3, keep 1 and 2, add a new one: the lead's answer on 3 disappears, the guest's stays
    const fresh = randomUUID();
    const edit = await as(member).patch(`/api/projects/${pid}/polls/${body.id}`, { opId: op(), expectedVersion: upd.data.version, patch: { options: [{ id: o[1]!, label: 'Motto 2' }, { id: o[0]!, label: 'Motto 1' }, { id: fresh, label: 'Motto neu' }] } });
    expect(edit.status).toBe(200);
    expect(edit.data.options.map((x: { label: string; yes: number }) => [x.label, x.yes])).toEqual([['Motto 2', 1], ['Motto 1', 0], ['Motto neu', 0]]);
    expect(edit.data.votes.find((v: { userId: string }) => v.userId === lead.id).answers).toEqual({});
    expect((await as(member).patch(`/api/projects/${pid}/polls/${body.id}`, { opId: op(), expectedVersion: upd.data.version, patch: { title: 'zu spät' } })).status).toBe(409);
    // validation: two options minimum, dates need a when
    expect((await as(member).post(`/api/projects/${pid}/polls`, { ...body, opId: op(), id: randomUUID(), options: [{ id: randomUUID(), label: 'nur eins' }] })).status).toBe(400);
    expect((await as(member).post(`/api/projects/${pid}/polls`, { ...body, opId: op(), id: randomUUID(), kind: 'dates' })).status).toBe(400);
  });

  it('only the creator or the lead deletes; deleting removes answers', async () => {
    const { body } = datesPoll();
    expect((await as(lead).post(`/api/projects/${pid}/polls`, body)).status).toBe(201);
    expect((await as(member).del(`/api/projects/${pid}/polls/${body.id}`, { opId: op() })).status).toBe(403);
    expect((await as(lead).del(`/api/projects/${pid}/polls/${body.id}`, { opId: op() })).status).toBe(200);
    expect((await as(lead).get(`/api/projects/${pid}/polls/${body.id}`)).status).toBe(404);
  });
  it('0.308: Erinnerung vor Fristende – einmal, nur wer nicht abgestimmt hat und die Abstimmung sieht', async () => {
    const { reminderDue, runPollReminders, dayBefore } = await import('../src/modules/polls/reminders.js');
    expect(dayBefore('2027-03-01')).toBe('2027-02-28');
    expect(reminderDue('2027-03-01', '2027-02-28', '08:59')).toBe(false);
    expect(reminderDue('2027-03-01', '2027-02-28', '09:00')).toBe(true);
    expect(reminderDue('2027-03-01', '2027-03-01', '17:00')).toBe(true);
    expect(reminderDue('2027-03-01', '2027-02-27', '12:00')).toBe(false);
    const { ids, body } = datesPoll({ title: 'Erinnerung bitte', deadline: '2027-03-01' });
    expect((await as(lead).post(`/api/projects/${pid}/polls`, body)).status).toBe(201);
    expect((await as(lead).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [ids[0]!]: 'yes' } })).status).toBe(200);
    const inbox = async (u: { cookie: string }) => ((await as(u).get('/api/notifications')).data.items as { kind: string; pollId?: string | null; title: string; excerpt: string | null }[]).filter((n) => n.kind === 'poll' && n.pollId === body.id);
    // too early: nothing
    await runPollReminders(new Date('2027-02-27T10:00:00Z'));
    expect(await inbox(member)).toHaveLength(0);
    // day before, 10:00 Berlin
    await runPollReminders(new Date('2027-02-28T09:30:00Z'));
    expect(await inbox(member)).toEqual([expect.objectContaining({ title: 'Erinnerung bitte', excerpt: 'Frist: 01.03.2027' })]);
    expect(await inbox(guest)).toHaveLength(1);
    expect(await inbox(lead)).toHaveLength(0);
    // once only
    await runPollReminders(new Date('2027-03-01T09:30:00Z'));
    expect(await inbox(member)).toHaveLength(1);
    // a new deadline gets a new reminder
    const cur = (await as(lead).get(`/api/projects/${pid}/polls/${body.id}`)).data;
    expect((await as(lead).patch(`/api/projects/${pid}/polls/${body.id}`, { opId: op(), expectedVersion: cur.version, patch: { deadline: '2027-03-10' } })).status).toBe(200);
    await runPollReminders(new Date('2027-03-09T09:30:00Z'));
    expect(await inbox(member)).toHaveLength(2);
    // deleting the poll removes its reminders
    expect((await as(lead).del(`/api/projects/${pid}/polls/${body.id}`, { opId: op() })).status).toBeLessThan(300);
    expect(await inbox(member)).toHaveLength(0);
  });

  it('0.315: Abstimmungen in der Suche – Volltext, Palette und Verlauf, nur für wer sie sieht', async () => {
    const id = randomUUID();
    expect((await as(member).post(`/api/projects/${pid}/polls`, { opId: op(), id, kind: 'choice', title: 'Ort fürs Grillfest', description: 'Bitte bis Freitag', multiple: false, allowMaybe: false, hideVotes: false, options: [{ id: randomUUID(), label: 'Garten' }, { id: randomUUID(), label: 'Halle' }] })).status).toBe(201);
    const full = (await as(guest).get(`/api/search/full?mode=contents&q=Grillfest`)).data;
    expect(full.items.map((x: { kind: string; id: string; tool: string }) => [x.kind, x.id, x.tool])).toEqual([['poll', id, 'polls']]);
    expect((await as(lead).get(`/api/search/full?mode=contents&q=Freitag&kind=poll`)).data.items.map((x: { id: string }) => x.id)).toEqual([id]);
    expect((await as(outsider).get(`/api/search/full?mode=contents&q=Grillfest`)).data.items).toEqual([]);
    const quick = (await as(member).get(`/api/search?q=grillfest`)).data;
    expect(quick.polls).toEqual([{ id, title: 'Ort fürs Grillfest', projectId: pid, projectName: 'Spielemesse', closed: false }]);
    expect((await as(outsider).get(`/api/search?q=grillfest`)).data.polls).toBeUndefined();
    const act = (await as(lead).get(`/api/search/full?mode=activities&kind=poll`)).data.items;
    expect(act.length).toBeGreaterThan(0);
    expect(act.every((x: { tool: string; kind: string }) => x.tool === 'polls' && x.kind === 'poll')).toBe(true);
    // Werkzeug aus → nicht mehr gefunden
    const p = (await as(lead).get(`/api/projects/${pid}`)).data;
    await as(lead).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    expect((await as(member).get(`/api/search/full?mode=contents&q=Grillfest`)).data.items).toEqual([]);
    expect((await as(member).get(`/api/search?q=grillfest`)).data.polls).toBeUndefined();
    const p2 = (await as(lead).get(`/api/projects/${pid}`)).data;
    await as(lead).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p2.version, patch: { tools: ['polls', 'events'] } });
  });

  it('0.315: Duplizieren/Vorlage – Abstimmungen kommen offen und leer mit', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const { ids, body } = datesPoll({ title: 'Kickoff-Termin', deadline: day(20), hideVotes: true });
    expect((await as(lead).post(`/api/projects/${pid}/polls`, body)).status).toBe(201);
    expect((await as(member).put(`/api/projects/${pid}/polls/${body.id}/vote`, { opId: op(), answers: { [ids[0]!]: 'yes' } })).status).toBe(200);
    expect((await as(lead).post(`/api/projects/${pid}/polls/${body.id}/link`, { opId: op(), expectedVersion: 1, on: true })).status).toBe(200);
    const old = datesPoll({ title: 'Alte Runde' });
    expect((await as(lead).post(`/api/projects/${pid}/polls`, old.body)).status).toBe(201);
    expect((await as(lead).post(`/api/projects/${pid}/polls/${old.body.id}/close`, { opId: op(), expectedVersion: 1, resultOptionId: old.ids[0] })).status).toBe(200);
    await db.update(schema.poll).set({ deadline: day(-3) }).where(eq(schema.poll.id, old.body.id));

    const copy = await as(lead).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Spielemesse 2027' });
    expect(copy.status).toBe(201);
    const items = (await as(lead).get(`/api/projects/${copy.data.id}/polls`)).data.items as { id: string; title: string; state: string; deadline: string | null; voters: number; hideVotes: boolean; resultOptionId: string | null; eventId: string | null; options: { label: string | null; when: { startDay: string } | null }[] }[];
    const k = items.find((x) => x.title === 'Kickoff-Termin')!;
    expect(k).toMatchObject({ state: 'open', deadline: day(20), voters: 0, hideVotes: true });
    expect(k.id).not.toBe(body.id);
    expect(k.options.map((o) => [o.label, o.when?.startDay])).toEqual([[null, '2027-02-04'], ['online', '2027-02-05'], [null, '2027-02-06']]);
    const [row] = await db.select().from(schema.poll).where(eq(schema.poll.id, k.id));
    expect(row).toMatchObject({ linkToken: null, remindedAt: null, closedAt: null });
    const a = items.find((x) => x.title === 'Alte Runde')!;
    expect(a).toMatchObject({ state: 'open', deadline: null, voters: 0, resultOptionId: null, eventId: null });
    expect(await db.select().from(schema.pollLinkVote).where(eq(schema.pollLinkVote.pollId, k.id))).toEqual([]);
  });
});
