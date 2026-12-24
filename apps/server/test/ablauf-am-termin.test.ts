import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Schedule and list of materials on the date (ADR 0352)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, eventId: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ana = await inviteNewUser(app, s.cookie, s.workspaceId, 'gala@werft.test');
    const p = (await c().post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Gala' })).data;
    pid = p.id;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'resources', 'people'] } });
    eventId = (await c().post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Galaabend', when: { allDay: false, startDay: '2027-03-06', startTime: '18:00', endTime: '23:59' } })).data.id;
    await c().patch(`/api/events/${eventId}/seating`, { opId: op(), expectedVersion: 0, patch: { menus: ['Fleisch', 'Vegetarisch'], fields: [{ id: 'f1', name: 'Rollstuhlplatz', kind: 'check' }] } });
    for (const [name, patch] of [
      ['Anna', { menu: 'Fleisch', companions: [{ id: 'k1', name: 'Ben', menu: 'Vegetarisch', child: true, diet: 'Nüsse' }] }],
      ['Carl', { menu: 'Fleisch', extra: { f1: true } }],
    ] as const) {
      const ct = (await c().post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name })).data.contact;
      const r = (await c().post(`/api/events/${eventId}/registrations`, { opId: op(), id: randomUUID(), contactId: ct.id, state: 'confirmed' })).data;
      const u = await c().patch(`/api/projects/${pid}/registrations/${r.id}`, { opId: op(), expectedVersion: r.version, patch });
      expect(u.status, JSON.stringify(u.data)).toBe(200);
    }
  });

  it('Schedule on the event shows the number of guests – also in the link and in the PDF', async () => {
    const r = await c().post(`/api/projects/${pid}/runsheets`, { opId: op(), title: 'Galaabend', day: '2027-03-06', start: '18:00', eventId, rows: [{ id: 'a', title: 'Menü', minutes: 90, who: 'Catering' }] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.eventId).toBe(eventId);
    expect(r.data.guests).toMatchObject({ persons: 3, children: 1, choiceLabel: 'Menü', choices: [{ label: 'Fleisch', n: 2 }, { label: 'Vegetarisch', n: 1 }], checks: [{ name: 'Rollstuhlplatz', n: 1 }], withNotes: 1 });
    expect(JSON.stringify(r.data.guests)).not.toContain('Anna');
    const s = await c().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'runsheet', targetId: r.data.id });
    const view = (await (await app.request(`/api/s/${s.data.url.split('/').pop()}`)).json()) as { runsheet: { guests: { persons: number } } };
    expect(view.runsheet.guests.persons).toBe(3);
    const pdf = await app.request(`/api/runsheets/${r.data.id}/pdf`, { headers: { cookie: ana.cookie } });
    expect(pdf.status).toBe(200);

    // Resolve and reset; foreign event is rejected
    const u = await c().patch(`/api/runsheets/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { eventId: null } });
    expect(u.data.guests).toBeNull();
    expect((await c().patch(`/api/runsheets/${r.data.id}`, { opId: op(), expectedVersion: u.data.version, patch: { eventId: randomUUID() } })).status).toBe(422);
  });

  it('List of materials on event; date deleted = connection empty', async () => {
    const m = await c().post(`/api/projects/${pid}/materials`, { opId: op(), title: 'Geschirr', eventId, outDay: '2027-03-05' });
    expect(m.status, JSON.stringify(m.data)).toBe(201);
    expect(m.data.eventId).toBe(eventId);
    // Draft without date can be deleted – the list remains, the connection becomes empty
    const draft = (await c().post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Probe', when: null })).data;
    const m2 = await c().post(`/api/projects/${pid}/materials`, { opId: op(), title: 'Probe-Deko', eventId: draft.id });
    expect(m2.data.eventId).toBe(draft.id);
    const d = await c().del(`/api/events/${draft.id}`, { opId: op() });
    expect(d.status, JSON.stringify(d.data)).toBe(200);
    const list = (await c().get(`/api/projects/${pid}/materials`)).data.items as { title: string; eventId: string | null }[];
    expect(list.find((x) => x.title === 'Probe-Deko')!.eventId).toBeNull();
  });
});
