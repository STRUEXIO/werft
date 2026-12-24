import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Kontakte als Sammelort: Dienstleister und Vorkommen (ADR 0351)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string, provider: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    ana = await inviteNewUser(app, s.cookie, ws, 'planung@werft.test');
    const p = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Gala 2027' })).data;
    pid = p.id;
    const u = await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'resources', 'people'] } });
    expect(u.status, JSON.stringify(u.data)).toBe(200);
    provider = (await c().post(`/api/workspaces/${ws}/providers`, { opId: op(), name: 'Gourmet Catering Müller', trade: 'Catering', contactName: 'Eva Müller' })).data.id;
  });

  it('Kontakt aus dem Verzeichnis bleibt verbunden; Liste zeigt Dienstleister', async () => {
    const id = crypto.randomUUID();
    const r = await c().post(`/api/projects/${pid}/people`, { opId: op(), id, name: 'Eva Müller', organization: 'Gourmet Catering Müller', providerId: provider });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.contact.provider).toEqual({ id: provider, name: 'Gourmet Catering Müller', trade: 'Catering' });
    const list = (await c().get(`/api/projects/${pid}/people`)).data.items;
    expect(list[0].provider.name).toBe('Gourmet Catering Müller');

    // Vorkommen im Ablaufplan („Wer“) und in der Materialliste (Lieferant)
    await c().post(`/api/projects/${pid}/runsheets`, { opId: op(), title: 'Galaabend', day: '2027-03-06', start: '18:00', rows: [{ id: 'a', title: 'Aperitif', minutes: 30, who: 'Catering Müller, Service' }, { id: 'b', title: 'Menü', minutes: 90, who: 'Gourmet Catering Müller' }, { id: 'c', title: 'Rede', minutes: 10, who: 'Vorstand' }] });
    await c().post(`/api/projects/${pid}/materials`, { opId: op(), title: 'Geschirr', rows: [{ id: 'x', name: 'Teller', qty: 200, supplier: 'gourmet catering müller' }, { id: 'y', name: 'Stehtisch', qty: 10, supplier: 'Party-Rent' }] });
    const one = (await c().get(`/api/projects/${pid}/people/${id}`)).data;
    expect(one.uses.runSheets).toEqual([expect.objectContaining({ title: 'Galaabend', rows: 1 })]);
    expect(one.uses.materials).toEqual([expect.objectContaining({ title: 'Geschirr', rows: 1 })]);

    // Verbindung lösen
    const u = await c().patch(`/api/projects/${pid}/people/${id}`, { opId: op(), expectedVersion: one.contact.version, patch: { providerId: null } });
    expect(u.status).toBe(200);
    expect(u.data.provider).toBeNull();
  });

  it('fremder oder unbekannter Dienstleister wird abgelehnt', async () => {
    const r = await c().post(`/api/projects/${pid}/people`, { opId: op(), id: crypto.randomUUID(), name: 'X', providerId: crypto.randomUUID() });
    expect(r.status).toBe(422);
  });
});
