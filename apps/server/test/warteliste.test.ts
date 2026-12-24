import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.311: waiting list on the form quota – full form still accepts, list does not count, lead moves people up */
dbDescribe('Formular-Warteliste', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const pub = () => client(app);
  const fields = [{ key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' }];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Workshop' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
  });

  it('voll mit Warteliste: annehmen, Platz nennen, nicht mitzählen; nachrücken und zurück', async () => {
    const id = randomUUID();
    const f = (await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id, title: 'Anmeldung', fields, limit: 1, waitlist: true })).data;
    expect(f.waitlist).toBe(true);
    const open = (await as(ana).patch(`/api/forms/${id}`, { opId: op(), expectedVersion: f.version, patch: { state: 'open' } })).data;
    const send = (name: string) => pub().post(`/api/f/${open.token}`, { submissionId: randomUUID(), answers: { name } });
    const a = await send('Anna');
    expect(a.status).toBe(201);
    expect(a.data.waitlist).toBeUndefined();
    expect((await pub().get(`/api/f/${open.token}`)).data).toMatchObject({ left: 0, waitlist: true });
    const b = await send('Bert');
    expect(b.status).toBe(201);
    expect(b.data.waitlist).toBe(1);
    const c = await send('Cleo');
    expect(c.data.waitlist).toBe(2);
    const st = (await pub().get(`/api/status/${b.data.status}`)).data;
    expect(st.waitlisted).toBe(true);
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { id: string; senderName: string | null; waitlisted?: boolean; version: number }[];
    const bert = items.find((i) => i.senderName === 'Bert')!;
    expect(items.filter((i) => i.waitlisted)).toHaveLength(2);
    // move up: no longer on the list, Cleo becomes first; the counter now exceeds the quota on purpose
    const up = await as(ana).patch(`/api/intake/${bert.id}`, { opId: op(), expectedVersion: bert.version, patch: { waitlisted: false } });
    expect(up.status).toBe(200);
    expect(up.data.waitlisted).toBeUndefined();
    expect((await pub().get(`/api/status/${b.data.status}`)).data.waitlisted).toBeUndefined();
    const hist = (await as(ana).get(`/api/intake/${bert.id}`)).data.history as { kind: string; to?: string }[];
    expect(hist.some((h) => h.kind === 'waitlist' && h.to === 'place')).toBe(true);
    // CSV has a waiting list column
    const csv = await (await app.request(`/api/forms/${id}/export.csv`, { headers: { cookie: ana.cookie } })).text();
    expect(csv.split('\r\n')[0]).toContain('"Warteliste"');
    // without waiting list: refused as before
    const cur = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items.find((x: { id: string }) => x.id === id);
    expect((await as(ana).patch(`/api/forms/${id}`, { opId: op(), expectedVersion: cur.version, patch: { waitlist: false } })).status).toBe(200);
    expect((await send('Dora')).status).toBe(410);
  });

  it('nur Formular-Vorgänge', async () => {
    const id = randomUUID();
    const r = await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Telefon' });
    expect((await as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: r.data.version, patch: { waitlisted: true } })).status).toBe(422);
  });

  it('0.315: die Warteliste kommt beim Duplizieren mit', async () => {
    expect((await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'Workshop Mai', fields, limit: 20, waitlist: true })).status).toBe(201);
    const copy = await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Kopie mit Formular' });
    expect(copy.status).toBe(201);
    const forms = (await as(ana).get(`/api/projects/${copy.data.id}/forms`)).data;
    const list = (forms.items ?? forms) as { title: string; waitlist: boolean; state: string }[];
    expect(list.find((x) => x.title === 'Workshop Mai')).toMatchObject({ waitlist: true, state: 'draft' });
  });
});
