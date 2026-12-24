import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * 0.141 (Nachprüfung 0.139.1 N03–N07): Zeitkosten über Korrekturen hinweg verlässlich – Gegenbuchung entfernter
 * Zeiten, Tag/Satz im Abgleich, Ausgaben aus Zeit nur über die Zeit korrigierbar, ältere Nachweise drehen nichts
 * zurück, Stundensätze auch bei gleichzeitigen Anfragen eindeutig.
 */
dbDescribe('Zeitkosten: Korrekturen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);

  async function project(name: string) {
    const pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data.id as string;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['time', 'budget'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const line = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Personal', planCents: 1_000_000 })).data.id as string;
    const rate = (cents: number, validFrom: string, validTo: string | null = null, userId: string | null = null) => as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId, cents, validFrom, validTo });
    const entry = async (u: User, day: string, minutes: number) => (await as(u).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day, minutes, state: 'submitted' })).data as { id: string; version: number };
    const release = async (from = '2026-10-01', to = '2026-10-31', userId: string | null = null) => {
      const r = await as(ana).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from, to, userId });
      expect(r.status).toBe(201);
      return r.data as { id: string; number: number };
    };
    const plan = async (rid: string) => (await as(ana).get(`/api/projects/${pid}/time-reports/${rid}/costs`)).data;
    const take = async (rid: string) => {
      const p = await plan(rid);
      return as(ana).post(`/api/projects/${pid}/time-reports/${rid}/costs`, { opId: op(), lineId: line, expectedPlan: p.planKey });
    };
    const actual = async () => ((await as(ana).get(`/api/projects/${pid}/budget`)).data.lines as { id: string; sums: { actualCents: number } }[]).find((l) => l.id === line)!.sums.actualCents;
    return { pid, line, rate, entry, release, plan, take, actual };
  }

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('N03: entfernte Buchung wird gegengebucht – 90 € → 30 € genau einmal, vollständiges Entfernen ergibt 0 €', async () => {
    const x = await project('N03');
    await x.rate(6000, '2026-01-01');
    const a = await x.entry(ben, '2026-10-05', 60);
    const b = await x.entry(ben, '2026-10-06', 30);
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await x.actual()).toBe(9000);
    expect((await as(ben).del(`/api/projects/${x.pid}/time/${a.id}`, { opId: op(), reason: 'doppelt erfasst' })).status).toBe(200);
    const r2 = await x.release();
    const p2 = await x.plan(r2.id);
    expect(p2).toMatchObject({ totalCents: -6000, correctionCents: -6000, newCents: 0, skipped: 1 });
    expect(p2.rows).toEqual([expect.objectContaining({ reason: 'removed', cents: -6000, minutes: -60 })]);
    expect((await x.take(r2.id)).status).toBe(201);
    expect(await x.actual()).toBe(3000);
    // Wiederholung ändert nichts
    expect((await x.take(r2.id)).status).toBe(422);
    expect(await x.actual()).toBe(3000);
    // letzte Buchung entfernt: leerer Nachweis ist zulässig und bucht gegen
    expect((await as(ben).del(`/api/projects/${x.pid}/time/${b.id}`, { opId: op(), reason: 'nicht angefallen' })).status).toBe(200);
    const r3 = await x.release();
    expect((await x.plan(r3.id)).totalCents).toBe(-3000);
    expect((await x.take(r3.id)).status).toBe(201);
    expect(await x.actual()).toBe(0);
    // nachvollziehbar: drei Ausgaben mit Herkunft
    const titles = ((await as(ana).get(`/api/projects/${x.pid}/budget`)).data.lines[0].expenses as { title: string; amountCents: number; origin: string }[]).map((e) => `${e.title}:${e.amountCents}:${e.origin}`);
    expect(titles.sort()).toEqual([`Arbeitszeit (Nachweis Nr. 1):9000:time`, `Korrektur Arbeitszeit (Nachweis Nr. 2):-6000:time`, `Korrektur Arbeitszeit (Nachweis Nr. 3):-3000:time`].sort());
    // ein leerer Nachweis ohne Bezug bleibt unzulässig
    expect((await as(ana).post(`/api/projects/${x.pid}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-12-01', to: '2026-12-31' })).status).toBe(422);
  });

  it('N03: Rücknahme in den Entwurf bucht gegen – aber nie Buchungen anderer Personen', async () => {
    const x = await project('N03b');
    await x.rate(6000, '2026-01-01');
    const a = await x.entry(ben, '2026-10-05', 60);
    await x.entry(ana, '2026-10-05', 60);
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await x.actual()).toBe(12000);
    // Ben nimmt seine Buchung zurück in den Entwurf; ein Personen-Nachweis für Ana storniert Bens Buchung nicht
    expect((await as(ben).patch(`/api/projects/${x.pid}/time/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { state: 'draft' }, reason: 'noch offen' })).status).toBe(200);
    const anaOnly = await x.release('2026-10-01', '2026-10-31', ana.id);
    expect((await x.plan(anaOnly.id)).totalCents).toBe(0);
    const all = await x.release();
    expect((await x.plan(all.id)).totalCents).toBe(-6000);
  });

  it('N04: anderer Tag mit anderem Satz ergibt die Differenz; Tag ohne Satzwechsel 0 €; Satzänderung allein bewertet nichts neu', async () => {
    const x = await project('N04');
    await x.rate(6000, '2026-01-01', '2026-10-15');
    const r90 = (await x.rate(9000, '2026-10-16')).data;
    let e = await x.entry(ben, '2026-10-05', 60);
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await x.actual()).toBe(6000);
    // Tag über die Satzgrenze
    e = (await as(ben).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { day: '2026-10-20' }, reason: 'falscher Tag' })).data;
    const r2 = await x.release();
    const p2 = await x.plan(r2.id);
    expect(p2.totalCents).toBe(3000);
    expect(p2.rows).toEqual([expect.objectContaining({ reason: 'day', cents: 3000, minutes: 0 })]);
    expect((await x.take(r2.id)).status).toBe(201);
    expect(await x.actual()).toBe(9000);
    // Tag ohne Satzwechsel: Fassung wird nachgeführt, keine Ausgabe
    e = (await as(ben).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { day: '2026-10-21' }, reason: 'Tag' })).data;
    const r3 = await x.release();
    expect((await x.plan(r3.id)).totalCents).toBe(0);
    const t3 = await x.take(r3.id);
    expect(t3.status).toBe(201);
    expect(t3.data.expenseId).toBeNull();
    // geänderte Satzdefinition allein: nichts neu bewertet
    await as(ana).patch(`/api/projects/${x.pid}/time-rates/${r90.id}`, { opId: op(), expectedVersion: r90.version, patch: { cents: 12000 } });
    const r4 = await x.release();
    expect(await x.plan(r4.id)).toMatchObject({ totalCents: 0, skipped: 1, rows: [] });
    // Minutenkorrektur danach: neuer Satz für die geänderte Fassung
    e = (await as(ben).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { minutes: 30 }, reason: 'Pause' })).data;
    const r5 = await x.release();
    expect((await x.plan(r5.id)).rows).toEqual([expect.objectContaining({ reason: 'minutes', cents: 6000 - 9000 })]);
  });

  it('N05: Ausgabe aus Zeitkosten nur über die Zeit korrigierbar – keine doppelte Entlastung', async () => {
    const x = await project('N05');
    await x.rate(6000, '2026-01-01');
    let e = await x.entry(ben, '2026-10-05', 60);
    expect((await x.take((await x.release()).id)).status).toBe(201);
    const exp = (await as(ana).get(`/api/projects/${x.pid}/budget`)).data.lines[0].expenses[0];
    expect(exp.origin).toBe('time');
    const fix = await as(ana).patch(`/api/projects/${x.pid}/budget/expenses/${exp.id}`, { opId: op(), expectedVersion: exp.version, patch: { amountCents: 3000 }, reason: 'halbe Stunde' });
    expect(fix.status).toBe(422);
    // Titel/Datum bleiben änderbar
    expect((await as(ana).patch(`/api/projects/${x.pid}/budget/expenses/${exp.id}`, { opId: op(), expectedVersion: exp.version, patch: { title: 'Arbeitszeit Oktober' }, reason: 'Titel' })).status).toBe(200);
    e = (await as(ben).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { minutes: 30 }, reason: 'Pause' })).data;
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await x.actual()).toBe(3000);
    expect((await x.plan((await x.release()).id)).mismatchCents).toBe(0);
  });

  it('N06: älterer überlappender Nachweis dreht die Korrektur nicht zurück (Monat → Woche → Monat; Gesamt → Person)', async () => {
    const x = await project('N06');
    await x.rate(6000, '2026-01-01');
    let e = await x.entry(ben, '2026-10-05', 60);
    const month = await x.release();
    expect((await x.take(month.id)).status).toBe(201);
    e = (await as(ben).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { minutes: 30 }, reason: 'Pause' })).data;
    const week = await x.release('2026-10-05', '2026-10-11');
    expect((await x.take(week.id)).status).toBe(201);
    expect(await x.actual()).toBe(3000);
    const again = await x.plan(month.id);
    expect(again).toMatchObject({ stale: 1, totalCents: 0 });
    expect((await x.take(month.id)).status).toBe(422);
    expect(await x.actual()).toBe(3000);

    // Gesamtbericht → Personenbericht: der neuere Personenbericht ist maßgeblich
    const y = await project('N06b');
    await y.rate(6000, '2026-01-01');
    let f = await y.entry(ben, '2026-10-05', 60);
    const total = await y.release();
    expect((await y.take(total.id)).status).toBe(201);
    f = (await as(ben).patch(`/api/projects/${y.pid}/time/${f.id}`, { opId: op(), expectedVersion: f.version, patch: { minutes: 90 }, reason: 'Nachtrag' })).data;
    const person = await y.release('2026-10-01', '2026-10-31', ben.id);
    expect((await y.take(person.id)).status).toBe(201);
    expect(await y.actual()).toBe(9000);
    expect(await y.plan(total.id)).toMatchObject({ stale: 1, totalCents: 0 });
  });

  it('N07: gleichzeitiges Anlegen ergibt genau einen Satz; nahtlose Folgezeiträume sind erlaubt', async () => {
    const x = await project('N07');
    const res = await Promise.all(Array.from({ length: 8 }, () => x.rate(6000, '2026-01-01')));
    expect(res.filter((r) => r.status === 201).length).toBe(1);
    expect(res.filter((r) => r.status === 422).length).toBe(7);
    const own = await Promise.all(Array.from({ length: 4 }, () => x.rate(7000, '2026-01-01', null, ben.id)));
    expect(own.filter((r) => r.status === 201).length).toBe(1);
    const items = (await as(ana).get(`/api/projects/${x.pid}/time-rates`)).data.items as { id: string; version: number; userId: string | null; conflict: boolean }[];
    expect(items.length).toBe(2);
    expect(items.every((r) => !r.conflict)).toBe(true);
    // nahtlos: Standard bis 15.10., neuer ab 16.10.
    const std = items.find((r) => r.userId === null)!;
    expect((await as(ana).patch(`/api/projects/${x.pid}/time-rates/${std.id}`, { opId: op(), expectedVersion: std.version, patch: { validTo: '2026-10-15' } })).status).toBe(200);
    expect((await x.rate(9000, '2026-10-16')).status).toBe(201);
    expect((await x.rate(9500, '2026-10-15')).status).toBe(422);
  });

  it('0.144: offene Übernahmen auffindbar; Ist-Zeitkosten je Aufgabe aus derselben Herkunft wie im Budget', async () => {
    const x = await project('Ist je Aufgabe');
    await x.rate(6000, '2026-01-01');
    const t1 = (await as(ana).post(`/api/projects/${x.pid}/tasks`, { opId: op(), title: 'Aufbau' })).data.id as string;
    const t2 = (await as(ana).post(`/api/projects/${x.pid}/tasks`, { opId: op(), title: 'Abbau' })).data.id as string;
    const e1 = (await as(ben).post(`/api/projects/${x.pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-05', minutes: 90, state: 'submitted', taskId: t1 })).data;
    await as(ben).post(`/api/projects/${x.pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-06', minutes: 30, state: 'submitted', taskId: t2 });
    await x.entry(ana, '2026-10-07', 20);
    const r1 = await x.release();
    expect((await as(ana).get(`/api/projects/${x.pid}/time-costs/open`)).data.items).toEqual([{ reportId: r1.id, reportNumber: r1.number, totalCents: 9000 + 3000 + 2000, missingRates: 0 }]);
    expect((await as(ben).get(`/api/projects/${x.pid}/time-costs/open`)).status).toBe(403);
    expect((await x.take(r1.id)).status).toBe(201);
    expect((await as(ana).get(`/api/projects/${x.pid}/time-costs/open`)).data.items).toEqual([]);
    expect((await as(ana).get(`/api/tasks/${t1}/costs`)).data.time).toEqual({ cents: 9000, minutes: 90 });
    expect((await as(ana).get(`/api/tasks/${t2}/costs`)).data.time).toEqual({ cents: 3000, minutes: 30 });
    const exp = (await as(ana).get(`/api/projects/${x.pid}/budget`)).data.lines[0].expenses[0];
    const br = (await as(ana).get(`/api/projects/${x.pid}/budget/expenses/${exp.id}/time`)).data;
    expect(br.rows.map((r: { title: string | null; cents: number }) => `${r.title ?? '–'}:${r.cents}`)).toEqual(['Aufbau:9000', 'Abbau:3000', '–:2000']);
    expect(br.rows.reduce((n: number, r: { cents: number }) => n + r.cents, 0)).toBe(br.amountCents);
    // Korrektur: Aufgabe zeigt den neuen Stand, die Korrektur-Ausgabe schlüsselt nur die Differenz auf
    await as(ben).patch(`/api/projects/${x.pid}/time/${e1.id}`, { opId: op(), expectedVersion: e1.version, patch: { minutes: 60 }, reason: 'Pause' });
    const r2 = await x.release();
    expect((await x.take(r2.id)).status).toBe(201);
    expect((await as(ana).get(`/api/tasks/${t1}/costs`)).data.time).toEqual({ cents: 6000, minutes: 60 });
    const corr = ((await as(ana).get(`/api/projects/${x.pid}/budget`)).data.lines[0].expenses as { id: string; amountCents: number }[]).find((e) => e.amountCents === -3000)!;
    expect((await as(ana).get(`/api/projects/${x.pid}/budget/expenses/${corr.id}/time`)).data.rows).toEqual([{ taskId: t1, title: 'Aufbau', hidden: false, minutes: 60, cents: -3000 }]);
  });

  it('R146-01: Zeitkosten an der Aufgabe nur aus sichtbaren Budgetpositionen – auch gemischt, nach Korrektur und Rechteentzug', async () => {
    const x = await project('Vertraulich');
    await x.rate(9000, '2026-01-01');
    const area = (await as(ana).post(`/api/projects/${x.pid}/areas`, { opId: op(), name: 'Vertrauliches Budget' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const hidden = (await as(ana).post(`/api/projects/${x.pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Geheim', planCents: 100000, areaId: area.id })).data.id as string;
    const task = (await as(ana).post(`/api/projects/${x.pid}/tasks`, { opId: op(), title: 'Allgemein' })).data.id as string;
    let e = (await as(ana).post(`/api/projects/${x.pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-05', minutes: 60, state: 'submitted', taskId: task })).data;
    const take = async (line: string) => {
      const r = await x.release();
      const p = await x.plan(r.id);
      return as(ana).post(`/api/projects/${x.pid}/time-reports/${r.id}/costs`, { opId: op(), lineId: line, expectedPlan: p.planKey });
    };
    expect((await take(hidden)).status).toBe(201);
    // nur verborgene Herkunft: Ben sieht die Aufgabe, aber keine Kosten/Minuten; Ana alles
    expect((await as(ben).get(`/api/tasks/${task}/costs`)).data).toMatchObject({ lines: [], time: null });
    expect((await as(ana).get(`/api/tasks/${task}/costs`)).data.time).toEqual({ cents: 9000, minutes: 60 });
    // gemischt: Korrektur (+30 min) landet in einer sichtbaren Position – Ben sieht nur diesen Beitrag
    e = (await as(ana).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { minutes: 90 }, reason: 'Nachtrag' })).data;
    expect((await take(x.line)).status).toBe(201);
    // Dauer nur bei vollständig sichtbarer Herkunft – sonst ließe sich der verborgene Teil ableiten
    expect((await as(ben).get(`/api/tasks/${task}/costs`)).data.time).toEqual({ cents: 4500, minutes: 0 });
    expect((await as(ana).get(`/api/tasks/${task}/costs`)).data.time).toEqual({ cents: 13500, minutes: 90 });
    // Rechte erteilt → alles; entzogen → wieder nur der sichtbare Beitrag
    expect((await as(ana).put(`/api/areas/${area.id}/members/${ben.id}`, { opId: op(), role: 'member' })).status).toBe(200);
    expect((await as(ben).get(`/api/tasks/${task}/costs`)).data.time).toEqual({ cents: 13500, minutes: 90 });
    expect((await as(ana).del(`/api/areas/${area.id}/members/${ben.id}`, { opId: op() })).status).toBe(200);
    expect((await as(ben).get(`/api/tasks/${task}/costs`)).data.time).toEqual({ cents: 4500, minutes: 0 });
  });

  it('R146-02: Aufgabenwechsel als Umbuchung – A → B, A → ohne, ohne → B, mit Minutenänderung; Wiederholung, ältere Nachweise', async () => {
    const x = await project('Umbuchung');
    await x.rate(6000, '2026-01-01');
    const mk = async (title: string) => (await as(ana).post(`/api/projects/${x.pid}/tasks`, { opId: op(), title })).data.id as string;
    const a = await mk('Aufbau');
    const b = await mk('Abbau');
    const timeOf = async (t: string) => (await as(ana).get(`/api/tasks/${t}/costs`)).data.time as { cents: number; minutes: number } | null;
    let e = (await as(ana).post(`/api/projects/${x.pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-05', minutes: 60, state: 'submitted', taskId: a })).data;
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await timeOf(a)).toEqual({ cents: 6000, minutes: 60 });
    const sumBefore = await x.actual();
    // nur die Aufgabe ändern: Vorschau nennt die Umordnung, keine neue Ausgabe, Projektsumme gleich
    e = (await as(ana).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { taskId: b }, reason: 'falsche Aufgabe' })).data;
    const r2 = await x.release();
    const p2 = await x.plan(r2.id);
    expect(p2).toMatchObject({ totalCents: 0, moves: [{ from: 'Aufbau', to: 'Abbau', fromCents: 6000, toCents: 6000 }], rows: [expect.objectContaining({ reason: 'task', cents: 0 })] });
    const opId = op();
    const t2 = await as(ana).post(`/api/projects/${x.pid}/time-reports/${r2.id}/costs`, { opId, lineId: x.line, expectedPlan: p2.planKey });
    expect(t2.status).toBe(201);
    expect(t2.data.expenseId).toBeNull();
    // Wiederholung (gleiche Operation) ohne Doppelbuchung
    expect((await as(ana).post(`/api/projects/${x.pid}/time-reports/${r2.id}/costs`, { opId, lineId: x.line, expectedPlan: p2.planKey })).data.expenseId).toBeNull();
    expect(await timeOf(a)).toEqual({ cents: 0, minutes: 0 });
    expect(await timeOf(b)).toEqual({ cents: 6000, minutes: 60 });
    expect(await x.actual()).toBe(sumBefore);
    // neue Operation: nichts mehr zu tun
    expect((await x.take(r2.id)).status).toBe(422);
    // danach Minuten ändern: A bleibt 0, B 30 €
    e = (await as(ana).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { minutes: 30 }, reason: 'Pause' })).data;
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await timeOf(a)).toEqual({ cents: 0, minutes: 0 });
    expect(await timeOf(b)).toEqual({ cents: 3000, minutes: 30 });
    // ältere Nachweise setzen die Zuordnung nicht zurück
    expect((await as(ana).get(`/api/projects/${x.pid}/time-reports/${r2.id}/costs`)).status).toBe(422);
    // B → ohne Aufgabe und gleichzeitig Minuten: Ausgleich an B, gültiger Betrag ohne Aufgabe
    e = (await as(ana).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { taskId: null, minutes: 45 }, reason: 'allgemein' })).data;
    const r4 = await x.release();
    expect((await x.plan(r4.id)).moves).toEqual([{ from: 'Abbau', to: null, fromCents: 3000, toCents: 4500 }]);
    expect((await x.take(r4.id)).status).toBe(201);
    expect(await timeOf(b)).toEqual({ cents: 0, minutes: 0 });
    expect(await x.actual()).toBe(4500);
    // ohne → A
    e = (await as(ana).patch(`/api/projects/${x.pid}/time/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { taskId: a }, reason: 'doch Aufbau' })).data;
    expect((await x.take((await x.release()).id)).status).toBe(201);
    expect(await timeOf(a)).toEqual({ cents: 4500, minutes: 45 });
    const last = await x.plan((await x.release()).id);
    expect(last).toMatchObject({ taskMismatch: 0, mismatchCents: 0 });
    // Altbestand vor 0.148 (Betrag hing an der alten Aufgabe): wird gemeldet, nicht umverteilt
    const { db, schema } = await import('../src/platform/db/index.js');
    const [tc] = await db.select().from(schema.timeCost).where((await import('drizzle-orm')).eq(schema.timeCost.entryId, e.id));
    await db.insert(schema.timeCostLine).values([
      { id: randomUUID(), projectId: x.pid, entryId: e.id, reportId: tc!.reportId, reportNumber: 0, expenseId: tc!.expenseId, taskId: b, day: '2026-10-05', minutes: 0, cents: 1000, reason: 'minutes' },
      { id: randomUUID(), projectId: x.pid, entryId: e.id, reportId: tc!.reportId, reportNumber: 0, expenseId: tc!.expenseId, taskId: a, day: '2026-10-05', minutes: 0, cents: -1000, reason: 'minutes' },
    ]);
    expect((await x.plan((await x.release()).id)).taskMismatch).toBe(1);
    // Aufschlüsselung je Ausgabe bleibt = Betrag
    for (const ex of (await as(ana).get(`/api/projects/${x.pid}/budget`)).data.lines[0].expenses as { id: string; amountCents: number }[]) {
      const br = (await as(ana).get(`/api/projects/${x.pid}/budget/expenses/${ex.id}/time`)).data;
      expect(br.rows.reduce((n: number, r: { cents: number }) => n + r.cents, 0)).toBe(ex.amountCents);
    }
  });
});
