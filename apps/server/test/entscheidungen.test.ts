import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Dec = { id: string; state: string; version: number; question: string; responsibleId: string | null; options: { id: string; label: string }[]; record: { id: string; text: string; rationale: string | null; optionId: string | null; supersedesId: string | null } | null; history: { id: string; text: string; rationale: string | null }[] };

/**
 * G11 Level 1 (ADR 0077): Decision requests. Approval scenario D1 (Supplementary report, p. 15): two places,
 * request with linked offers, decision with reasoning, booking task; later, new decision replaces the old one
 * (old reasoning remains legible); unauthorized guests see neither offers nor the title.
 */
dbDescribe('Decision requests (G11)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Directed by (Orga)
  let ben: User; // Member
  let gast: User; // Guest only in the area "Partner"
  let pid: string;
  let intern: string;
  let partner: string;
  const as = (u: User) => client(app, u.cookie);
  const create = (u: User, body: object) => as(u).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), ...body });
  const get = async (u: User, id: string) => (await as(u).get(`/api/decisions/${id}`)).data as Dec;
  const register = async (u: User, filter: string) => (await as(u).get(`/api/projects/${pid}/register?filter=${filter}`)).data as { counts: Record<string, number>; items: { key: string; type: string; state: string; title: string; target: { kind: string } }[] };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerakademie' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files', 'approvals'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const a1 = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Orga intern' })).data;
    await as(ana).patch(`/api/areas/${a1.id}`, { opId: op(), expectedVersion: a1.version, patch: { visibility: 'team' } });
    intern = a1.id;
    partner = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Partner' })).data.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'partner@extern.test', access: 'edit', wholeProject: false, areaIds: [partner] });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Paula Partner', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('D1: Request with offers, decision with reasoning, booking task; new decision replaces the old one', async () => {
    const r = await create(ana, {
      question: 'Welcher Veranstaltungsort?',
      context: 'Zwei Angebote liegen vor.',
      options: [
        { id: 'o1', label: 'Stadthalle' },
        { id: 'o2', label: 'Bürgerhaus' },
      ],
      responsibleId: ana.id,
      dueDate: '2027-02-01',
      areaId: intern,
    });
    expect(r.status).toBe(201);
    const d = r.data as Dec;
    expect(d).toMatchObject({ state: 'open', record: null, history: [] });
    // Link offers as material (file in the internal area)
    const folder = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Angebote', areaId: intern })).data;
    const up = await app.request(`/api/projects/${pid}/files?folder=${folder.id}&opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Angebot-Stadthalle.txt', 'x-werft-upload': '1' }, body: 'Angebot' });
    const fileId = (await up.json()).file.id as string;
    expect((await as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'decision', id: d.id }, to: { kind: 'file', id: fileId }, on: true })).status).toBeLessThan(300);
    // Register: Waiting for me
    const mine = await register(ana, 'mine');
    expect(mine.items.map((x) => x.title)).toContain('Welcher Veranstaltungsort?');
    const steps = (await as(ana).get(`/api/projects/${pid}/next-steps?today=2027-01-10`)).data.items as { kind: string; target: { kind: string; id: string } }[];
    expect(steps.find((s) => s.kind === 'decide')?.target).toMatchObject({ kind: 'decision', id: d.id });

    // decide – only the responsible person, with version
    expect((await as(ben).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: d.version, text: 'x' })).status).toBe(404); // Ben does not see the area
    const rec = await as(ana).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: d.version, optionId: 'o1', text: 'Stadthalle', rationale: 'Barrierefrei und günstiger.' });
    expect(rec.status).toBe(200);
    expect(rec.data).toMatchObject({ state: 'decided', record: { optionId: 'o1', text: 'Stadthalle', rationale: 'Barrierefrei und günstiger.', supersedesId: null } });
    // parallel second decision with old version → conflict, nothing double
    expect((await as(ana).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: d.version, optionId: 'o2', text: 'Bürgerhaus' })).status).toBe(409);
    // Follow-up work: booking task with origin; decision remains decided
    // ADR 0112: Request is in an area without a list → first demand, then create list there
    expect((await as(ana).post(`/api/decisions/${d.id}/tasks`, { opId: op(), title: 'Stadthalle buchen' })).data.code).toBe('no_safe_list');
    const t = await as(ana).post(`/api/decisions/${d.id}/tasks`, { opId: op(), title: 'Stadthalle buchen', safeList: true });
    expect(t.status).toBe(201);
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=decision&id=${d.id}`)).data.items as { kind: string; title: string; relation: string | null }[];
    expect(links.map((l) => `${l.kind}:${l.title}`).sort()).toEqual(['file:Angebot-Stadthalle.txt', 'task:Stadthalle buchen']);
    const fromTask = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${t.data.id}`)).data.items;
    expect(fromTask).toEqual([expect.objectContaining({ kind: 'decision', title: 'Welcher Veranstaltungsort?' })]);

    // later: location changes – new decision replaces the old, old justification remains legible
    const cur = await get(ana, d.id);
    const again = await as(ana).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: cur.version, optionId: 'o2', text: 'Bürgerhaus', rationale: 'Stadthalle abgesagt.' });
    expect(again.data.record).toMatchObject({ text: 'Bürgerhaus', supersedesId: cur.record!.id });
    expect(again.data.history).toEqual([expect.objectContaining({ text: 'Stadthalle', rationale: 'Barrierefrei und günstiger.' })]);
    // A decision cannot be silently changed
    expect((await as(ana).patch(`/api/decisions/${d.id}`, { opId: op(), expectedVersion: again.data.version, patch: { question: 'Anders' } })).status).toBe(422);
    const decided = await register(ana, 'decided');
    expect(decided.items.find((x) => x.title === 'Welcher Veranstaltungsort?')).toMatchObject({ type: 'decision', state: 'decided', target: { kind: 'decision' } });

    // not eligible: Guest and member without area see neither title nor offers
    for (const u of [gast, ben]) {
      expect((await as(u).get(`/api/decisions/${d.id}`)).status).toBe(404);
      const all = JSON.stringify([await register(u, 'open'), await register(u, 'decided'), (await as(u).get(`/api/projects/${pid}/decisions`)).data, (await as(u).get(`/api/projects/${pid}/activity`)).data]);
      expect(all).not.toContain('Veranstaltungsort');
      // the follow-up task lies in an open list (own view) – offers and justifications are not
      expect(all).not.toContain('Angebot-Stadthalle');
      expect(all).not.toContain('Barrierefrei');
    }
    // The history is also unchangeable in the database
    const { sql } = await import('../src/platform/db/index.js');
    await expect(sql`update decision_record set text = 'manipuliert' where request_id = ${d.id}`).rejects.toThrow(/unveränderlich/);
  });

  it('Responsible: Member or named guest who sees the area; no link guest; notification', async () => {
    expect((await create(ana, { question: 'Intern?', responsibleId: gast.id, areaId: intern })).status).toBe(422); // Guest does not see "Orga intern"
    expect((await create(ana, { question: 'x', responsibleId: 'gibt-es-nicht' })).status).toBe(422);
    const d = (await create(ana, { question: 'Welches Catering?', responsibleId: gast.id, areaId: partner })).data as Dec;
    const n = (await as(gast).get('/api/notifications')).data.items as { kind: string; decisionId: string | null }[];
    expect(n[0]).toMatchObject({ kind: 'decision', decisionId: d.id });
    // Then the guest decides, but does not ask.
    expect((await as(gast).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: d.version, text: 'Regional' })).status).toBe(200);
    expect((await as(gast).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), question: 'x', responsibleId: gast.id, areaId: partner })).status).toBe(403);
    const back = (await as(ana).get('/api/notifications')).data.items as { kind: string; decisionId: string | null }[];
    expect(back.some((x) => x.kind === 'decided' && x.decisionId === d.id)).toBe(true);
    // Linkguest cannot be responsible
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    if (p.sharing === 'off') await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { sharing: 'on' } });
    const link = await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'comment' });
    expect(link.status).toBeLessThan(300);
    const token = (link.data.url as string).split('/l/')[1];
    const joined = await client(app).post(`/api/pl/${token}/join`, { name: 'Lina Link' });
    expect(joined.status).toBeLessThan(300);
    const lg = { cookie: cookieFrom(joined.res), id: '' };
    lg.id = (await client(app, lg.cookie).get('/api/me')).data.user.id;
    expect((await create(ana, { question: 'Link?', responsibleId: lg.id })).status).toBe(422);
  });

  it('Draft: only the creator sees it; open asks only then; withdraw remains traceable', async () => {
    const d = (await create(ben, { question: 'Welches Thema für den Abschluss?', responsibleId: ana.id, open: false })).data as Dec;
    expect(d.state).toBe('draft');
    expect((await as(ana).get(`/api/decisions/${d.id}`)).status).toBe(404);
    expect((await register(ana, 'open')).items.map((x) => x.title)).not.toContain('Welches Thema für den Abschluss?');
    expect((await register(ben, 'open')).items.find((x) => x.title === 'Welches Thema für den Abschluss?')?.state).toBe('draft');
    const before = ((await as(ana).get('/api/notifications')).data.items as { decisionId: string | null }[]).filter((x) => x.decisionId === d.id).length;
    expect(before).toBe(0);
    const o = await as(ben).post(`/api/decisions/${d.id}/open`, { opId: op(), expectedVersion: d.version });
    expect(o.data.state).toBe('open');
    expect(((await as(ana).get('/api/notifications')).data.items as { decisionId: string | null }[]).some((x) => x.decisionId === d.id)).toBe(true);
    // Time limit and possibilities change as long as open; duplicate identifier rejected
    expect((await as(ben).patch(`/api/decisions/${d.id}`, { opId: op(), expectedVersion: o.data.version, patch: { options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] } })).status).toBe(422);
    const u = await as(ben).patch(`/api/decisions/${d.id}`, { opId: op(), expectedVersion: o.data.version, patch: { dueDate: '2027-03-01', options: [{ id: 'a', label: 'Robotik' }] } });
    expect(u.status).toBe(200);
    expect((await as(ana).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: u.data.version, optionId: 'zz', text: 'x' })).status).toBe(422);
    // Then, whoever asked, no longer asked.
    const w = await as(ben).post(`/api/decisions/${d.id}/withdraw`, { opId: op(), reason: 'Programm steht schon' });
    expect(w.data).toMatchObject({ state: 'withdrawn', withdrawReason: 'Programm steht schon' });
    expect((await as(ana).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: w.data.version, text: 'x' })).status).toBe(422);
    expect((await register(ana, 'decided')).items.find((x) => x.title === 'Welches Thema für den Abschluss?')?.state).toBe('withdrawn');
    // A draft that is withdrawn disappears completely
    const e = (await create(ben, { question: 'Nur eine Idee', responsibleId: ana.id, open: false })).data as Dec;
    expect((await as(ben).post(`/api/decisions/${e.id}/withdraw`, { opId: op() })).status).toBe(200);
    expect((await as(ben).get(`/api/decisions/${e.id}`)).status).toBe(404);
  });

  it('From a conversation: topic as origin, area of the topic; area dissolve takes the request with', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: [...p.tools, 'talk'] } });
    const topic = (await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Shuttle oder nicht?', body: 'Was meint ihr?', areaId: partner })).data;
    const d = (await create(ana, { question: 'Shuttle bestellen?', responsibleId: ana.id, topicId: topic.id })).data as Dec & { areaId: string | null; topicId: string };
    expect(d).toMatchObject({ areaId: partner, topicId: topic.id });
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=decision&id=${d.id}`)).data.items;
    expect(links).toEqual([expect.objectContaining({ kind: 'topic', id: topic.id })]);
    expect((await as(ana).del(`/api/areas/${partner}`, { opId: op() })).status).toBeLessThan(300);
    expect(((await get(ana, d.id)) as Dec & { areaId: string | null }).areaId).toBeNull();
  });
});
