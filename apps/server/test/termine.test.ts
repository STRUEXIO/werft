import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Ev = { id: string; title: string; state: string; allDay: boolean; startDay: string | null; endDay: string | null; startTime: string | null; endTime: string | null; startAt: string | null; endAt: string | null; timeZone: string; version: number; cancelReason: string | null; responsibleIds: string[] };

/**
 * W3 Stufe 1 (ADR 0072): Termine als eigener Inhalt. Entwurf ohne Zeit, ganztägig mehrtägig, mit Uhrzeit und Zone,
 * Zeitumstellung (gibt es nicht / doppelt), Absage bleibt nachvollziehbar, Vorbereitung als Aufgabe mit Herkunft,
 * Sicht nach Bereich (Gäste lesen nur), Kalender-Abo mit Terminen, Duplizieren mit Verschiebung (K13–K16).
 */
dbDescribe('Termine (W3)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let intern: string;
  const as = (u: User) => client(app, u.cookie);
  const create = (u: User, body: object) => as(u).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), ...body });
  const list = async (u: User) => (await as(u).get(`/api/projects/${pid}/events`)).data.items as Ev[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Orga intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = area.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('Entwurf ohne Zeit; ganztägig mehrtägig (Ende einschließlich); mit Uhrzeit in Ortszeit', async () => {
    const d = await create(ana, { title: 'Aufbautag' });
    expect(d.status).toBe(201);
    expect(d.data).toMatchObject({ state: 'draft', startDay: null, timeZone: 'Europe/Berlin' });
    const m = await create(ana, { title: 'Messe Didacta', when: { allDay: true, startDay: '2027-03-09', endDay: '2027-03-13' }, location: 'Köln' });
    expect(m.data).toMatchObject({ state: 'scheduled', allDay: true, startDay: '2027-03-09', endDay: '2027-03-13', startAt: null });
    expect((await create(ana, { title: 'x', when: { allDay: true, startDay: '2027-03-09', endDay: '2027-03-08' } })).status).toBe(422);
    const t = await create(ana, { title: 'Standbesprechung', when: { allDay: false, startDay: '2027-03-08', startTime: '17:30', endTime: '18:15' }, responsibleIds: [ben.id] });
    expect(t.data).toMatchObject({ state: 'scheduled', allDay: false, startDay: '2027-03-08', endDay: '2027-03-08', startTime: '17:30', endTime: '18:15', startAt: '2027-03-08T16:30:00.000Z', responsibleIds: [ben.id] });
    // über Nacht und in einer anderen Zone gemeint
    const n = await create(ana, { title: 'Nachtaufbau', when: { allDay: false, startDay: '2027-03-08', startTime: '22:00', endDay: '2027-03-09', endTime: '06:00', timeZone: 'Europe/London' } });
    expect(n.data).toMatchObject({ startAt: '2027-03-08T22:00:00.000Z', endAt: '2027-03-09T06:00:00.000Z', timeZone: 'Europe/London' });
    expect((await create(ana, { title: 'x', when: { allDay: false, startDay: '2027-03-08', startTime: '10:00', endTime: '09:00' } })).status).toBe(422);
    expect((await create(ana, { title: 'x', responsibleIds: ['gibt-es-nicht'] })).status).toBe(422);
    // Reihenfolge: nach Tag, Entwürfe zuletzt
    expect((await list(ana)).map((e) => e.state)).toEqual(['scheduled', 'scheduled', 'scheduled', 'draft']);
  });

  it('Zeitumstellung: Frühjahr gibt es nicht, Herbst doppelt – erst mit Auswahl', async () => {
    const gap = await create(ana, { title: 'Frühschicht', when: { allDay: false, startDay: '2027-03-28', startTime: '02:30', endTime: '04:00' } });
    expect(gap.status).toBe(422);
    expect(gap.data.code).toBe('time_gap');
    const amb = await create(ana, { title: 'Nachtschicht', when: { allDay: false, startDay: '2026-10-25', startTime: '02:30', endTime: '04:00' } });
    expect(amb.data.code).toBe('time_ambiguous');
    const ok = await create(ana, { title: 'Nachtschicht', when: { allDay: false, startDay: '2026-10-25', startTime: '02:30', endTime: '04:00', pick: 'later' } });
    expect(ok.data).toMatchObject({ startAt: '2026-10-25T01:30:00.000Z', startTime: '02:30' });
  });

  it('verschieben mit Version; absagen bleibt sichtbar; Entwürfe löschen, Geplantes nicht', async () => {
    const e = (await list(ana)).find((x) => x.allDay && x.startDay === '2027-03-09')!;
    expect((await as(ana).patch(`/api/events/${e.id}`, { opId: op(), expectedVersion: e.version + 5, patch: { title: 'x' } })).status).toBe(409);
    const moved = await as(ana).patch(`/api/events/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { when: { allDay: true, startDay: '2027-03-16', endDay: '2027-03-20' } } });
    expect(moved.data).toMatchObject({ startDay: '2027-03-16', endDay: '2027-03-20' });
    const c = await as(ana).post(`/api/events/${e.id}/cancel`, { opId: op(), reason: 'Messe verschoben' });
    expect(c.data).toMatchObject({ state: 'cancelled', cancelReason: 'Messe verschoben', startDay: '2027-03-16' });
    expect((await as(ana).del(`/api/events/${e.id}`, { opId: op() })).status).toBe(422);
    const back = await as(ana).post(`/api/events/${e.id}/cancel`, { opId: op(), cancelled: false });
    expect(back.data.state).toBe('scheduled');
    const draft = (await list(ana)).find((x) => x.state === 'draft')!;
    expect((await as(ana).del(`/api/events/${draft.id}`, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(`/api/events/${draft.id}`)).status).toBe(404);
    const act = (await as(ana).get(`/api/projects/${pid}/activity?limit=30`)).data.items as { meta: { action?: string } }[];
    expect(act.map((x) => x.meta.action)).toEqual(expect.arrayContaining(['event-created', 'event-moved', 'event-cancelled', 'event-restored']));
  });

  it('Vorbereitung: Aufgabe mit Frist vor dem Termin und Herkunft in beide Richtungen', async () => {
    const e = (await list(ana)).find((x) => x.allDay && x.startDay === '2027-03-16')!;
    const t = await as(ana).post(`/api/events/${e.id}/tasks`, { opId: op(), title: 'Standgrafik drucken lassen', daysBefore: 14 });
    expect(t.status).toBe(201);
    expect(t.data.dueDate).toBe('2027-03-02');
    const fromTask = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${t.data.id}`)).data.items;
    expect(fromTask).toEqual([expect.objectContaining({ kind: 'event', id: e.id, relation: 'prepFor', day: '2027-03-16' })]);
    const fromEvent = (await as(ana).get(`/api/projects/${pid}/links?kind=event&id=${e.id}`)).data.items;
    expect(fromEvent).toEqual([expect.objectContaining({ kind: 'task', id: t.data.id, relation: 'prep' })]);
  });

  it('Sicht nach Bereich; Gäste lesen nur; Kalender-Abo mit Terminen ohne Verborgenes', async () => {
    const secret = await create(ana, { title: 'Budgetrunde', areaId: intern, when: { allDay: false, startDay: '2027-03-01', startTime: '09:00', endTime: '10:00' } });
    expect(secret.status).toBe(201);
    expect((await list(ben)).map((e) => e.title)).not.toContain('Budgetrunde');
    expect((await as(ben).get(`/api/events/${secret.data.id}`)).status).toBe(404);
    // 0.77.1: Termin-Ereignisse sind Inhaltsereignisse – Verlauf und Live-Abgleich nur für Sichtbares
    expect(JSON.stringify((await as(ben).get(`/api/projects/${pid}/activity`)).data)).not.toContain('Budgetrunde');
    expect(JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data)).toContain('Budgetrunde');
    expect((await list(gast)).map((e) => e.title)).toEqual(expect.arrayContaining(['Messe Didacta', 'Standbesprechung']));
    expect((await create(gast, { title: 'Gast-Termin' })).status).toBe(403);
    const any = (await list(gast))[0]!;
    expect((await as(gast).patch(`/api/events/${any.id}`, { opId: op(), expectedVersion: any.version, patch: { title: 'x' } })).status).toBe(403);
    expect((await create(ben, { title: 'Von Ben' })).status).toBe(201); // Mitglieder legen an
    // Abo des Gastes: Termine ja (mit Uhrzeit als Zeitpunkt), Budgetrunde nein, Absage mit Status
    const e = (await list(ana)).find((x) => x.title === 'Standbesprechung')!;
    await as(ana).post(`/api/events/${e.id}/cancel`, { opId: op(), reason: null });
    const url = (await as(gast).post(`/api/projects/${pid}/calendar-feed`, { opId: op() })).data.url;
    const ics = await (await app.request(new URL(url).pathname)).text();
    expect(ics).toContain('SUMMARY:Messe Didacta');
    expect(ics).toContain('DTSTART;VALUE=DATE:20270316');
    expect(ics).toContain('DTEND;VALUE=DATE:20270321'); // Ende einschließlich → exklusiv im Kalender
    expect(ics).toContain('DTSTART:20270308T163000Z');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('LOCATION:Köln');
    expect(ics).not.toContain('Budgetrunde');
    expect(ics).not.toContain('Hugo');
  });

  it('Duplizieren mit neuem Starttermin: Termine wandern mit, Ortszeit bleibt über die Zeitumstellung', async () => {
    const p2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Herbsttreffen' })).data.id;
    const tid = (await as(ana).post(`/api/projects/${p2}/tasks`, { opId: op(), title: 'Einladen', dueDate: '2027-03-15' })).data.id;
    expect(tid).toBeTruthy();
    await as(ana).post(`/api/projects/${p2}/events`, { opId: op(), id: randomUUID(), title: 'Treffen', when: { allDay: false, startDay: '2027-03-20', startTime: '10:00', endTime: '12:00' } });
    await as(ana).post(`/api/projects/${p2}/events`, { opId: op(), id: randomUUID(), title: 'Abgesagt', when: { allDay: true, startDay: '2027-03-21' } });
    const ab = (await as(ana).get(`/api/projects/${p2}/events`)).data.items.find((x: Ev & { title: string }) => x.title === 'Abgesagt');
    await as(ana).post(`/api/events/${ab.id}/cancel`, { opId: op() });
    const copy = await as(ana).post(`/api/projects/${p2}/duplicate`, { opId: op(), name: 'Herbsttreffen 2', shiftTo: '2027-03-29' });
    expect(copy.status).toBe(201);
    const evs = (await as(ana).get(`/api/projects/${copy.data.id}/events`)).data.items as (Ev & { title: string })[];
    expect(evs.map((x) => x.title)).toEqual(['Treffen']);
    // +14 Tage über die Umstellung am 28.03.: weiterhin 10:00 Ortszeit (UTC eine Stunde früher)
    expect(evs[0]).toMatchObject({ startDay: '2027-04-03', startTime: '10:00', startAt: '2027-04-03T08:00:00.000Z', state: 'scheduled' });
  });

  it('Programmpunkte (ADR 0076): Ablauf speichern, Fassung prüfen, im Abo und in der Kopie', async () => {
    const p3 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Werkstatt' })).data.id;
    await as(ana).post(`/api/projects/${p3}/events`, { opId: op(), id: randomUUID(), title: 'Workshop', when: { allDay: false, startDay: '2027-05-10', startTime: '09:00', endTime: '16:00' } });
    const ev = (await as(ana).get(`/api/projects/${p3}/events`)).data.items[0] as Ev & { agenda: unknown[] };
    expect(ev.agenda).toEqual([]);
    const agenda = [
      { id: 'a1', time: '09:00', title: 'Einstieg' },
      { id: 'a2', time: '12:30', title: 'Mittagspause' },
      { id: 'a3', time: null, title: 'Feedbackrunde' },
    ];
    const r = await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: ev.version, patch: { agenda } });
    expect(r.status).toBe(200);
    expect(r.data.agenda).toEqual(agenda);
    // veraltete Fassung, doppelte Kennung, zu viele, falsche Uhrzeit
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: ev.version, patch: { agenda: [] } })).status).toBe(409);
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: r.data.version, patch: { agenda: [agenda[0], agenda[0]] } })).status).toBe(422);
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: r.data.version, patch: { agenda: Array.from({ length: 31 }, (_, i) => ({ id: `x${i}`, time: null, title: 'x' })) } })).status).toBe(400);
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: r.data.version, patch: { agenda: [{ id: 'z', time: '25:00', title: 'x' }] } })).status).toBe(400);
    // Abo: Ablauf in der Beschreibung
    const url = (await as(ana).post(`/api/projects/${p3}/calendar-feed`, { opId: op() })).data.url;
    const ics = (await (await app.request(new URL(url).pathname)).text()).replace(/\r\n /g, '');
    expect(ics).toContain('DESCRIPTION:09:00 Einstieg\\n12:30 Mittagspause\\n– Feedbackrunde\\n\\nhttp');
    // Kopie behält den Ablauf
    const copy = await as(ana).post(`/api/projects/${p3}/duplicate`, { opId: op(), name: 'Werkstatt 2' });
    expect((await as(ana).get(`/api/projects/${copy.data.id}/events`)).data.items[0].agenda).toEqual(agenda);
  });

  it('Serien (ADR 0079): wöchentlich bis zu einem Tag, Zeitumstellung, „dieser und folgende“ ändern und absagen, Kopie', async () => {
    const p4 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kurs' })).data.id;
    const ev = (u: User) => as(u).get(`/api/projects/${p4}/events`).then((r) => r.data.items as (Ev & { series: { id: string; index: number; count: number } | null; cancelReason: string | null })[]);
    // Dienstags 18:00, über die Umstellung am 28.03.2027 hinweg – Ortszeit bleibt
    const r = await as(ana).post(`/api/projects/${p4}/events`, { opId: op(), id: randomUUID(), title: 'Kursabend', when: { allDay: false, startDay: '2027-03-16', startTime: '18:00', endTime: '20:00' }, series: { unit: 'week', interval: 1, until: '2027-04-13' } });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ series: { index: 1, count: 5 }, skipped: [] });
    let all = await ev(ana);
    expect(all.map((e) => `${e.startDay} ${e.startTime}`)).toEqual(['2027-03-16 18:00', '2027-03-23 18:00', '2027-03-30 18:00', '2027-04-06 18:00', '2027-04-13 18:00']);
    expect(all[2]!.startAt).toBe('2027-03-30T16:00:00.000Z'); // Sommerzeit
    // Uhrzeit, die es an einem Tag nicht gibt: dieser Tag entfällt und wird genannt
    const gap = await as(ana).post(`/api/projects/${p4}/events`, { opId: op(), id: randomUUID(), title: 'Nachtwache', when: { allDay: false, startDay: '2027-03-21', startTime: '02:30', endTime: '03:30' }, series: { unit: 'week', interval: 1, count: 3 } });
    expect(gap.data.skipped).toEqual(['2027-03-28']);
    expect(gap.data.series.count).toBe(2);
    // Ohne Ende: abgelehnt
    expect((await as(ana).post(`/api/projects/${p4}/events`, { opId: op(), id: randomUUID(), title: 'x', when: { allDay: true, startDay: '2027-05-01' }, series: { unit: 'week', interval: 1 } })).status).toBe(400);
    // dritter Termin und folgende: neuer Ort und eine Stunde später
    all = (await ev(ana)).filter((e) => e.title === 'Kursabend');
    const third = all[2]!;
    const u = await as(ana).patch(`/api/events/${third.id}`, { opId: op(), expectedVersion: third.version, scope: 'following', patch: { location: 'Raum 2', when: { allDay: false, startDay: '2027-03-31', startTime: '19:00', endTime: '21:00' } } });
    expect(u.status).toBe(200);
    all = (await ev(ana)).filter((e) => e.title === 'Kursabend');
    expect(all.map((e) => `${e.startDay} ${e.startTime}`)).toEqual(['2027-03-16 18:00', '2027-03-23 18:00', '2027-03-31 19:00', '2027-04-07 19:00', '2027-04-14 19:00']);
    // nur diesen: der vierte bleibt, der fünfte unverändert
    const fourth = all[3]!;
    await as(ana).patch(`/api/events/${fourth.id}`, { opId: op(), expectedVersion: fourth.version, patch: { title: 'Kursabend mit Gast' } });
    all = await ev(ana);
    expect(all.filter((e) => e.title === 'Kursabend mit Gast')).toHaveLength(1);
    // ab dem vierten absagen
    const c = await as(ana).post(`/api/events/${fourth.id}/cancel`, { opId: op(), reason: 'Kurs endet früher', scope: 'following' });
    expect(c.data.state).toBe('cancelled');
    all = (await ev(ana)).filter((e) => e.series?.id === r.data.series.id);
    expect(all.map((e) => e.state)).toEqual(['scheduled', 'scheduled', 'scheduled', 'cancelled', 'cancelled']);
    // Kopie: neue Serie ohne abgesagte, neu gezählt
    const copy = await as(ana).post(`/api/projects/${p4}/duplicate`, { opId: op(), name: 'Kurs 2' });
    const evs = ((await as(ana).get(`/api/projects/${copy.data.id}/events`)).data.items as (Ev & { series: { id: string; index: number; count: number } | null })[]).filter((e) => e.title.startsWith('Kursabend'));
    expect(evs.map((e) => `${e.series!.index}/${e.series!.count}`)).toEqual(['1/3', '2/3', '3/3']);
    expect(evs[0]!.series!.id).not.toBe(r.data.series.id);
  });
});
