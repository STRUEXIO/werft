import { randomUUID } from 'node:crypto';
import { addDays, todayIn } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; dueDate: string | null; version: number; completedAt: string | null };
type Linked = { kind: string; id: string; title: string; relation: string | null; roles?: { role: string; contribution: string | null }[] };

/**
 * ADR 0171 (Briefing „Zusammenhänge“ W5): drei Piloten als durchgängige Arbeitswege mit echten Rollen – Leitung (Ana),
 * Mitglied (Ben) und eingeschränkter Gast. Je Pilot mindestens eine Übergabe, eine verspätete Änderung, ein fehlender
 * Zugriff und ein Rückweg. Ergänzt `pilotvorlagen.test.ts` (W0) um die neuen Teile; Testkonten, keine echten Gäste.
 */
dbDescribe('W5: Arbeitswege der Pilotvorlagen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);
  const today = todayIn('Europe/Berlin');
  const install = async (key: string, body: object) => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), anchors: {}, roles: {}, modules: [], ...body });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data.id as string;
  };
  const tasks = async (u: User, pid: string) => (await as(u).get(`/api/projects/${pid}/tasks?state=all`)).data.items as Task[];
  const byTitle = async (pid: string, title: string) => (await tasks(ana, pid)).find((t) => t.title === title)!;
  const links = async (u: User, pid: string, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as Linked[];
  const areaId = async (pid: string, name: string) => (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.areas.find((a: { name: string }) => a.name === name).id as string;
  const guest = async (pid: string, email: string, name: string, scope: object) => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email, ...scope });
    if (inv.status !== 201) throw new Error(JSON.stringify(inv.data));
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id } as User;
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('Arbeitsweg steht in jeder Pilotfassung – mit Werkzeug, Ergebnis und Grenze', async () => {
    for (const [key, n] of [['T13', 7], ['T31', 6], ['T19', 6]] as const) {
      const pid = await install(key, { name: `Weg ${key}` });
      const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
      expect(plan.workpath).toHaveLength(n);
      expect(plan.workpath.every((w: { creates: string; tool: string }) => w.creates.length > 0 && w.tool)).toBe(true);
    }
  });

  it('Workshop (T13): Termin + Vorbereitung, Kontakt mit Beitrag, verspätete Änderung ohne Duplikat, Übergabe, Rückweg', async () => {
    const day = addDays(today, 30);
    const pid = await install('T13', { name: 'Workshop Sensorik', anchors: { workshop: day }, roles: { dozentin: ben.id } });
    const helfer = await guest(pid, 'helfer@extern.test', 'Hugo Helfer', { access: 'execute', wholeProject: false, areaIds: [await areaId(pid, 'Helfer')], onlyAssigned: true });
    const ev = (await as(ana).get(`/api/projects/${pid}/events`)).data.items.find((e: { title: string }) => e.title === 'Workshop');
    expect(ev.startDay).toBe(day);
    // Vorbereitung hängt am Termin (Beziehung + gebundene Frist)
    const lernziel = await byTitle(pid, 'Lernziel abstimmen');
    expect((await links(ana, pid, 'task', lernziel.id)).find((l) => l.kind === 'event')).toMatchObject({ id: ev.id });
    // Kontakt mit Rolle und Beitrag am Termin – Personendaten nur mit Recht (Leitung)
    const contact = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: contact, name: 'Dr. Rita Robotik' })).status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/link-roles`, { opId: op(), id: randomUUID(), contactId: contact, target: { kind: 'event', id: ev.id }, role: 'Referentin', contribution: 'Einführung Sensorik' })).status).toBe(201);
    const fromEvent = (await links(ana, pid, 'event', ev.id)).find((l) => l.kind === 'contact');
    expect(fromEvent).toMatchObject({ title: 'Dr. Rita Robotik', roles: [expect.objectContaining({ role: 'Referentin', contribution: 'Einführung Sensorik' })] });
    // fehlender Zugriff: Mitglied ohne Personendaten-Recht sieht keinen Kontakt, der Helfer nicht einmal den Termin
    expect((await links(ben, pid, 'event', ev.id)).some((l) => l.kind === 'contact')).toBe(false);
    expect((await as(helfer).get(`/api/projects/${pid}/links?kind=event&id=${ev.id}`)).status).toBe(404);
    // verspätete Änderung: Workshop eine Woche später – Vorbereitungen wandern mit, keine doppelte Arbeit
    const before = (await tasks(ana, pid)).length;
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    const later = addDays(day, 7);
    const preview = (await as(ana).get(`/api/projects/${pid}/anchors/workshop/preview?date=${later}`)).data;
    expect(preview.changes.some((c: { taskId: string }) => c.taskId === lernziel.id)).toBe(true);
    expect((await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan.version, date: later })).status).toBe(200);
    expect((await byTitle(pid, 'Lernziel abstimmen')).dueDate).toBe(addDays(lernziel.dueDate!, 7));
    expect((await tasks(ana, pid)).length).toBe(before);
    // Übergabe: Dozentin führt durch → Auswertung ist der beschriftete nächste Schritt; Rückweg in beide Richtungen
    const durch = await byTitle(pid, 'Workshop durchführen');
    expect((await as(ben).patch(`/api/tasks/${durch.id}`, { opId: op(), expectedVersion: durch.version, patch: { completed: true } })).status).toBe(200);
    const auswerten = await byTitle(pid, 'Rückmeldungen auswerten');
    expect((await links(ana, pid, 'task', durch.id)).find((l) => l.id === auswerten.id)?.relation).toBe('next');
    expect((await links(ana, pid, 'task', auswerten.id)).find((l) => l.id === durch.id)?.relation).toBe('nextOf');
    // Die Auswertung liegt im internen Bereich: die Dozentin sieht von dort weder Titel noch Verweis
    expect(JSON.stringify(await links(ben, pid, 'task', durch.id))).not.toContain('Rückmeldungen auswerten');
    expect((await as(ben).get(`/api/projects/${pid}/links?kind=task&id=${auswerten.id}`)).status).toBe(404);
  });

  it('Gefördertes Vorhaben (T19): Plananteil → Zeit → Nachweis → bestätigte Kostenübernahme einmalig; Partner ohne Finanzen', async () => {
    const pid = await install('T19', { name: 'Förderung Werkstatt', anchors: { abgabe: addDays(today, 60), bericht: addDays(today, 400) }, roles: { finanzen: ben.id } });
    const partner = await guest(pid, 'partner@extern.test', 'Paula Partner', { access: 'comment', wholeProject: false, areaIds: [await areaId(pid, 'Partner')] });
    const line = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Personal', planCents: 500_000 })).data.id;
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Werkstatt durchführen' })).data;
    // Plananteil: Summe der Position bleibt gleich
    expect((await as(ana).put(`/api/projects/${pid}/budget/lines/${line}/allocations/${t.id}`, { opId: op(), cents: 200_000 })).status).toBe(200);
    const plan = async () => ((await as(ana).get(`/api/projects/${pid}/budget`)).data.lines as { id: string; planCents: number; sums: { actualCents: number } }[]).find((l) => l.id === line)!;
    expect((await plan()).planCents).toBe(500_000);
    // Zeit (Mitglied) → Nachweis (Leitung)
    await as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: null, cents: 5000, validFrom: '2026-01-01', validTo: null });
    expect((await as(ben).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day: today, minutes: 120, state: 'submitted', taskId: t.id })).status).toBe(201);
    const from = `${today.slice(0, 7)}-01`;
    const report = (await as(ana).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from, to: addDays(today, 0) })).data;
    expect((await plan()).sums.actualCents).toBe(0); // Freigeben bucht noch nichts
    // Übersicht bietet die Übernahme an – ohne zu buchen
    const sig = ((await as(ana).get(`/api/projects/${pid}/signals?today=${today}`)).data.signals as { card: string; items: { id: string; action?: string }[] }[]).find((c) => c.card === 'time');
    expect(sig?.items).toContainEqual(expect.objectContaining({ id: report.id, action: 'costs' }));
    // bestätigte Kostenübernahme – einmal
    const p = (await as(ana).get(`/api/projects/${pid}/time-reports/${report.id}/costs`)).data;
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${report.id}/costs`, { opId: op(), lineId: line, expectedPlan: p.planKey })).status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${report.id}/costs`, { opId: op(), lineId: line, expectedPlan: p.planKey })).status).not.toBe(201);
    expect((await plan()).sums.actualCents).toBe(10_000);
    // Herkunft: Ist-Kosten an der Aufgabe aus dem Nachweis
    const costs = (await as(ana).get(`/api/tasks/${t.id}/costs`)).data;
    expect(JSON.stringify(costs)).toContain('10000');
    // fehlender Zugriff: Partner sieht weder Budget noch Zeiten
    expect([403, 404]).toContain((await as(partner).get(`/api/projects/${pid}/budget`)).status);
    expect([403, 404]).toContain((await as(partner).get(`/api/projects/${pid}/time-reports/${report.id}/costs`)).status);
  });
});
