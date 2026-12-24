import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Status = { id: string; name: string; category: 'open' | 'active' | 'done'; version: number };

/**
 * ADR 0126 (Nachprüfung 0.111 U01 Stufe 1): Spalten frei benennen, Bedeutung sichtbar festlegen. Offen ↔ in Arbeit frei;
 * über „abgeschlossen“ hinweg nur bei leerer Spalte (nie still abhaken oder Abschlussdaten verlieren); immer eine offene
 * und eine abgeschlossene Spalte.
 */
dbDescribe('Bedeutung der Board-Spalten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let pid: string;
  const as = () => client(app, ana.cookie);
  const statuses = async () => (await as().get(`/api/projects/${pid}/snapshot`)).data.statuses as Status[];
  const patch = async (s: Status, p: Record<string, unknown>) => as().patch(`/api/statuses/${s.id}`, { opId: op(), expectedVersion: s.version, patch: p });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string, ws: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Redaktion' })).data.id;
  });

  it('Umbenennen ändert die Bedeutung nicht: „Ergebnis“ bleibt abgeschlossen', async () => {
    const done = (await statuses()).find((s) => s.category === 'done')!;
    expect((await patch(done, { name: 'Ergebnis' })).data).toMatchObject({ name: 'Ergebnis', category: 'done' });
    const t = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Text', statusId: done.id })).data;
    expect(t.completedAt).not.toBeNull();
  });

  it('Spaltenfarbe wird validiert, versioniert gespeichert und lässt sich zurücksetzen', async () => {
    const s = (await statuses())[0]!;
    const invalid = await patch(s, { color: 'red; background: url(example)' });
    expect(invalid.status).toBe(400);
    const colored = await patch(s, { color: '#2563eb' });
    expect(colored.status).toBe(200);
    expect(colored.data).toMatchObject({ color: '#2563eb', category: s.category, version: s.version + 1 });
    expect((await statuses()).find(x => x.id === s.id)).toMatchObject({ color: '#2563eb' });
    expect((await patch(s, { color: '#dc2626' })).status).toBe(409);
    const renamed = await patch(colored.data, { name: s.name });
    expect(renamed.data.color).toBe('#2563eb');
    expect((await patch(renamed.data, { color: null })).data.color).toBeNull();
  });

  it('Die Erledigt-Markierung ist optional und eindeutig; Umkonfigurieren erhält Abschlussdaten', async () => {
    const old = (await statuses()).find(s => s.category === 'done')!;
    const s = (await as().post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Abgelegt', category: 'active' })).data as Status;
    expect((await patch(s, { category: 'done' })).status).toBe(422);
    expect((await patch(old, { category: 'active' })).status).toBe(200);
    const done = (await patch(s, { category: 'done' })).data;
    expect(done).toMatchObject({ category: 'done', wipLimit: null });
    const task = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Archivtext', statusId: s.id })).data;
    expect(task.completedAt).not.toBeNull();
    expect((await patch(done, { category: 'active' })).status).toBe(200);
    expect((await as().get(`/api/tasks/${task.id}`)).data.completedAt).toBe(task.completedAt);
    for (const open of (await statuses()).filter(s => s.category === 'open')) expect((await patch(open, { category: 'active' })).status).toBe(200);
    expect((await statuses()).every(s => s.category === 'active')).toBe(true);
    const next = await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ohne Pflichtstatus' });
    expect(next.status).toBe(201); expect(next.data.completedAt).toBeNull();
  });
});
