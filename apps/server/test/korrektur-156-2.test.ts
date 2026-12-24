import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { backupState, BACKUP_CLOCK_SKEW_MS } from '../src/modules/administration/storage.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/** 0.156.2 – Nachprüfung 0.156.0, Paket 2: R156-03 Sicherungsstatus validieren, R156-04 Tagesgrenzen halboffen. */
describe('R156-03: Sicherungsstatus nur bei gültiger Form grün', () => {
  const now = Date.parse('2027-03-10T12:00:00Z');
  const at = '2027-03-10T02:00:00Z';
  const st = (raw: unknown) => backupState(typeof raw === 'string' ? raw : JSON.stringify(raw), now).state;
  it('true/false/fehlend/Text/null/Wurzel/Zeitstempel', () => {
    expect(st({ ok: true, at })).toBe('ok');
    expect(st({ ok: true, at, detail: 'restic', size: 12 })).toBe('ok'); // zusätzliche Felder stören nicht
    expect(st({ ok: false, at })).toBe('failed');
    expect(st({ at })).toBe('invalid');
    expect(st({ ok: 'true', at })).toBe('invalid');
    expect(st({ ok: 'false', at })).toBe('invalid');
    expect(st({ ok: null, at })).toBe('invalid');
    expect(st({ ok: 1, at })).toBe('invalid');
    expect(st([{ ok: true, at }])).toBe('invalid');
    expect(st('null')).toBe('invalid');
    expect(st('"ok"')).toBe('invalid');
    expect(st({ ok: true })).toBe('invalid');
    expect(st({ ok: true, at: 'gestern' })).toBe('invalid');
    expect(st({ ok: true, at: '2027-03-10' })).toBe('invalid'); // nur Tag, keine Zeit
    expect(st({ ok: true, at: '2027-03-08T02:00:00Z' })).toBe('stale');
    expect(st({ ok: true, at: new Date(now + BACKUP_CLOCK_SKEW_MS - 1000).toISOString() })).toBe('ok'); // kleine Uhrtoleranz
    expect(st({ ok: true, at: '2027-03-11T12:00:00Z' })).toBe('invalid'); // Zukunft
    expect(st({ ok: true, at, detail: 5 })).toBe('invalid');
    expect(st('kaputt')).toBe('invalid');
  });
});

dbDescribe('R156-04: Mein Tag schneidet Zeitgebundenes halboffen mit dem Tag der Person', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const agenda = async (day: string, tz = 'Europe/Berlin') =>
    ((await as(ana).get(`/api/me/day/blocks?today=${day}&tz=${encodeURIComponent(tz)}`)).data.agenda as { title: string; startTime: string | null; endTime: string | null }[]).map((x) => `${x.title} ${x.startTime ?? ''}-${x.endTime ?? ''}`);
  const ev = (title: string, when: object) => as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title, when, responsibleIds: [ana.id] });
  const shift = (title: string, when: object) => as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title, userId: ana.id, when });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'resources'] } });
    expect((await ev('Bis Mitternacht', { allDay: false, startDay: '2027-03-10', startTime: '23:00', endDay: '2027-03-11', endTime: '00:00' })).status).toBe(201);
    expect((await shift('Nachtdienst', { startDay: '2027-03-10', startTime: '23:00', endDay: '2027-03-11', endTime: '00:00' })).status).toBe(201);
    expect((await ev('Eine Minute drüber', { allDay: false, startDay: '2027-03-10', startTime: '23:30', endDay: '2027-03-11', endTime: '00:01' })).status).toBe(201);
    await ev('Ab Mitternacht', { allDay: false, startDay: '2027-03-11', startTime: '00:00', endTime: '01:00' });
    await ev('Messe drei Tage', { allDay: true, startDay: '2027-03-10', endDay: '2027-03-12' });
    // Zeitumstellung (Berlin, 28.03.2027: 02:00 → 03:00)
    await ev('Umstellung', { allDay: false, startDay: '2027-03-28', startTime: '01:30', endTime: '03:30' });
  });

  it('Ende genau 00:00 gehört nicht zum nächsten Tag; 00:01 schon; Beginn 00:00 ja', async () => {
    expect(await agenda('2027-03-10')).toEqual(['Messe drei Tage -', 'Bis Mitternacht 23:00-24:00', 'Nachtdienst 23:00-24:00', 'Eine Minute drüber 23:30-']);
    expect(await agenda('2027-03-11')).toEqual(['Messe drei Tage -', 'Ab Mitternacht 00:00-01:00', 'Eine Minute drüber 00:00-00:01']);
  });

  it('mehrtägig ganztägig bleibt am letzten Tag; Zeitzone der Person; Sommerzeit', async () => {
    expect(await agenda('2027-03-12')).toEqual(['Messe drei Tage -']);
    expect(await agenda('2027-03-13')).toEqual([]);
    // London: eine Stunde früher – „Bis Mitternacht“ endet dort um 23:00 desselben Tages
    expect(await agenda('2027-03-10', 'Europe/London')).toContain('Bis Mitternacht 22:00-23:00');
    expect(await agenda('2027-03-11', 'Europe/London')).not.toContain('Bis Mitternacht 00:00-00:00');
    expect(await agenda('2027-03-28')).toEqual(['Umstellung 01:30-03:30']);
    expect(await agenda('2027-03-29')).toEqual([]);
  });
});
