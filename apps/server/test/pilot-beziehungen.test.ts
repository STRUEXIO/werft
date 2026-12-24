import { addDays, fromAnchor, holidayCheck } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; dueDate: string | null; binding?: { eventId: string; offset: number; unit: string } | null };

/**
 * ADR 0118 (Nachprüfung 0.111, Pilotvorlagen T13/T08/T31/T50): Fassungen mit Beziehungen. Vorbereitungen hängen am
 * Termin (wandern mit Termin UND Stichtag), Kosten an der Arbeit, nächste Schritte beschriftet, Zeit an Aufgaben.
 */
dbDescribe('Pilotvorlagen mit Beziehungen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  const as = (u: User) => client(app, u.cookie);
  const install = async (key: string, body: object) => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), anchors: {}, roles: {}, modules: [], ...body });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data.id as string;
  };
  const tasks = async (pid: string) => (await as(ana).get(`/api/projects/${pid}/tasks?state=all`)).data.items as Task[];
  const task = async (pid: string, title: string) => (await tasks(pid)).find((t) => t.title === title)!;
  const links = async (pid: string, kind: string, id: string) => (await as(ana).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as { kind: string; id: string; title: string; relation?: string | null }[];
  const today = new Date().toISOString().slice(0, 10);
  const bw = holidayCheck('DE-BW');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
  });

  it('T13 Fassung 5: Vorbereitungen wandern mit dem Termin; „Vorbereitung für“; Auswertung als nächster Schritt', async () => {
    const day = addDays(today, 60);
    const pid = await install('T13', { name: 'Workshop Robotik', anchors: { workshop: day } });
    const technik = await task(pid, 'Technik testen');
    const ev = (await as(ana).get(`/api/projects/${pid}/events`)).data.items[0];
    expect(technik).toMatchObject({ dueDate: addDays(day, -1), binding: { eventId: ev.id, offset: -1, unit: 'days' } });
    expect((await task(pid, 'Unterlagen fertigstellen')).binding).toMatchObject({ offset: -5, unit: 'workdays' });
    // ADR 0167 (W1): echte Abhängigkeiten stehen mit in der Liste (nicht lösbar)
    expect((await links(pid, 'task', technik.id)).filter((x) => x.relation !== 'neededBy' && x.relation !== 'needs')).toEqual([expect.objectContaining({ kind: 'event', relation: 'prepFor' })]);
    const durch = await task(pid, 'Workshop durchführen');
    expect(await links(pid, 'task', durch.id)).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Rückmeldungen auswerten', relation: 'next' })]));
    expect((await as(ana).get(`/api/tasks/${(await task(pid, 'Raum bestätigen')).id}/costs`)).data.lines.map((l: { title: string }) => l.title)).toEqual(['Raum und Verpflegung']);
    // Termin von Hand verschieben → gebundene Vorbereitungen folgen
    const moved = addDays(day, 7);
    const e = (await as(ana).get(`/api/events/${ev.id}`)).data;
    const pv = (await as(ana).post(`/api/events/${ev.id}/move-preview`, { when: { allDay: false, startDay: moved, startTime: '09:00', endTime: '16:00' } })).data;
    expect(pv.tasks.map((x: { title: string }) => x.title)).toContain('Technik testen');
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: e.version, patch: { when: { allDay: false, startDay: moved, startTime: '09:00', endTime: '16:00' } } })).status).toBe(200);
    expect((await task(pid, 'Technik testen')).dueDate).toBe(addDays(moved, -1));
    expect((await task(pid, 'Unterlagen fertigstellen')).dueDate).toBe(fromAnchor(moved, -5, 'workdays', bw));
  });

  it('T13 ohne Datum: Stichtag setzen gibt Termin UND gebundenen Vorbereitungen ihr Datum (Vorschau = Ergebnis)', async () => {
    const pid = await install('T13', { name: 'Workshop offen' });
    expect((await task(pid, 'Technik testen')).dueDate).toBeNull();
    const day = addDays(today, 45);
    const prev = (await as(ana).get(`/api/projects/${pid}/anchors/workshop/preview?date=${day}`)).data;
    expect(prev.changes).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Technik testen', to: addDays(day, -1) })]));
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    expect((await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan.version, date: day })).status).toBe(200);
    expect((await task(pid, 'Technik testen')).dueDate).toBe(addDays(day, -1));
    expect((await task(pid, 'Materialliste prüfen')).dueDate).toBe(addDays(day, -7));
    // Stichtag erneut verschieben: Termin und Vorbereitungen gemeinsam
    const later = addDays(day, 14);
    const plan2 = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan2.version, date: later });
    expect((await as(ana).get(`/api/projects/${pid}/events`)).data.items[0].startDay).toBe(later);
    expect((await task(pid, 'Technik testen')).dueDate).toBe(addDays(later, -1));
  });

  it('T08 Fassung 5: Kosten hängen an der Arbeit; Aufbau an den Aufbautermin gebunden', async () => {
    const start = addDays(today, 90);
    const pid = await install('T08', { name: 'Messe 2027', anchors: { messebeginn: start, messeende: addDays(start, 3) } });
    const aufbau = await task(pid, 'Aufbau samt Techniktest abschließen');
    expect(aufbau).toMatchObject({ dueDate: addDays(start, -1), binding: { offset: 0 } });
    const costs = (await as(ana).get(`/api/tasks/${aufbau.id}/costs`)).data;
    expect(costs.lines.map((l: { title: string }) => l.title)).toEqual(['Standbau']);
    const messe = await task(pid, 'Messe durchführen');
    expect(await links(pid, 'task', messe.id)).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Anfragen verteilen und Nachbereitung dokumentieren', relation: 'next' })]));
  });

  it('T31 Fassung 5 und T50 Fassung 3: nächste Schritte beschriftet, Werkzeug „Zeit“', async () => {
    const pid = await install('T31', { name: 'Flyer Kundin', anchors: { abgabe: addDays(today, 40) } });
    const entwurf = await task(pid, 'Ersten Entwurf erstellen');
    expect(await links(pid, 'task', entwurf.id)).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Rückmeldungen zu Fassung 1 einarbeiten', relation: 'next' })]));
    expect((await as(ana).get(`/api/projects/${pid}`)).data.tools).toContain('time');
    const t50 = await install('T50', { name: 'Service intern' });
    expect((await as(ana).get(`/api/projects/${t50}`)).data.tools).toContain('time');
  });
});
