import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { kind: string; id: string; title: string; relation?: string | null; day?: string | null };

/**
 * ADR 0117 (Nachprüfung 0.111 F05, Teil Kontakte/Einsätze): Aufgabe ↔ Kontakt („Ansprechperson“) und Aufgabe ↔ Einsatz.
 * Kontakte nur mit Personendaten-Recht (sonst weder Name noch Verknüpfen), Einsätze nur für Planende; Löschen eines
 * Kontakts entfernt die Verknüpfung.
 */
dbDescribe('Aufgaben mit Kontakten und Einsätzen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let taskId: string;
  let contactId: string;
  let shiftId: string;
  const as = (u: User) => client(app, u.cookie);
  const links = async (u: User, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data?.items as Item[] | undefined;
  const link = (u: User, to: { kind: string; id: string }, on = true) => as(u).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: taskId }, to, on });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['people', 'resources'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    taskId = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standplan abstimmen' })).data.id;
    contactId = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Lena Messeleitung', email: 'lena@messe.test' })).data.contact.id;
    shiftId = (await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Standaufbau', when: { startDay: '2027-03-08', startTime: '08:00', endTime: '12:00' } })).data.id;
  });

  it('Leitung: Ansprechperson und Einsatz an der Aufgabe, Rückrichtung beschriftet', async () => {
    expect((await link(ana, { kind: 'contact', id: contactId })).status).toBe(200);
    expect((await link(ana, { kind: 'shift', id: shiftId })).status).toBe(200);
    const at = (await links(ana, 'task', taskId))!;
    expect(at).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'contact', title: 'Lena Messeleitung', relation: 'contact' }), expect.objectContaining({ kind: 'shift', title: 'Standaufbau', relation: 'shift', day: '2027-03-08' })]));
    expect(await links(ana, 'contact', contactId)).toEqual([expect.objectContaining({ kind: 'task', id: taskId, relation: 'contactFor' })]);
    expect(await links(ana, 'shift', shiftId)).toEqual([expect.objectContaining({ kind: 'task', id: taskId, relation: 'shiftFor' })]);
  });

  it('Mitglied ohne Personendaten-Recht: Einsatz ja, Kontakt weder sichtbar noch verknüpfbar', async () => {
    const at = (await links(ben, 'task', taskId))!;
    expect(at.map((x) => x.kind)).toEqual(['shift']);
    expect(JSON.stringify(at)).not.toContain('Lena');
    expect((await as(ben).get(`/api/projects/${pid}/links?kind=contact&id=${contactId}`)).status).toBe(404);
    expect((await link(ben, { kind: 'contact', id: contactId }, false)).status).toBe(404);
    // freigeschaltet: sieht die Ansprechperson
    await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [ben.id] });
    expect((await links(ben, 'task', taskId))!.map((x) => x.kind).sort()).toEqual(['contact', 'shift']);
  });

  it('Gast: weder Kontakt noch Einsatz', async () => {
    expect((await links(gast, 'task', taskId)) ?? []).toEqual([]);
    expect((await as(gast).get(`/api/projects/${pid}/links?kind=shift&id=${shiftId}`)).status).toBe(404);
  });

  it('Kontakt löschen entfernt die Verknüpfung', async () => {
    expect((await as(ana).del(`/api/projects/${pid}/people/${contactId}`, { opId: op() })).status).toBe(200);
    expect((await links(ana, 'task', taskId))!.map((x) => x.kind)).toEqual(['shift']);
  });
});
