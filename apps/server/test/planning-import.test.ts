import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { dbDescribe, resetDatabase, makeApp, setupInstance, client } from './helpers.js';
import { db, sql } from '../src/platform/db/index.js';
import { planConnection, planSource } from '../src/modules/planning/schema.js';
import { connectCalendar, updateSource, timeline } from '../src/modules/planning/service.js';
import { syncNextCalendar } from '../src/modules/planning/worker.js';
import { planHttp } from '../src/modules/planning/security.js';

vi.mock('../src/modules/planning/security.js', async (original) => ({
  ...(await original<typeof import('../src/modules/planning/security.js')>()),
  planHttp: vi.fn(),
}));

// Echter PostgreSQL-Rundlauf: Discovery, Auswahl speichern, Worker-Abruf und jsonb-Snapshot.
// Keine echten Kalender, Zugangsdaten oder externen Netzwerkanfragen.
dbDescribe('Kalenderimport in PostgreSQL', () => {
  let userId: string;
  const oldKey = process.env.WERFT_PLAN_KEY;
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:demo-"kalender"@example.invalid',
    'DTSTART:' + day + 'T100000Z', 'DTEND:' + day + 'T110000Z',
    'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Testtermin', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:ganztag@example.invalid',
    'DTSTART;VALUE=DATE:' + day, 'SUMMARY:Ganztag', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:point@example.invalid',
    'DTSTART:' + day + 'T000000Z', 'SUMMARY:Zeitpunkt', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:explicit-point@example.invalid',
    'DTSTART:' + day + 'T010000Z', 'DTEND:' + day + 'T010000Z',
    'SUMMARY:Expliziter Zeitpunkt', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const response = (body: string, status = 200) => ({ body, status, headers: {} });
  const sourceUrl = 'https://p39-caldav.icloud.com/demo/calendars/one/';
  const prop = (href: string, value: string) =>
    '<d:response><d:href>' + href + '</d:href><d:propstat><d:prop>' +
    value + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
  const multistatus = (value: string) =>
    '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    value + '</d:multistatus>';

  beforeAll(async () => {
    process.env.WERFT_PLAN_KEY = 'a'.repeat(64);
    await resetDatabase();
    const app = await makeApp();
    const { cookie } = await setupInstance(app, 'calendar-import@example.invalid');
    const me = await client(app, cookie).get<{ user: { id: string } }>('/api/me');
    userId = me.data.user.id;
  });
  afterAll(async () => {
    if (oldKey === undefined) delete process.env.WERFT_PLAN_KEY;
    else process.env.WERFT_PLAN_KEY = oldKey;
    await sql.end();
  });

  it.each(['caldav', 'ics'] as const)('speichert %s-Termine und Wiederholungen nach dem Aktivieren', async (provider) => {
    vi.mocked(planHttp).mockReset();
    await db.delete(planConnection).where(eq(planConnection.userId, userId));
    if (provider === 'ics') {
      vi.mocked(planHttp).mockResolvedValue(response(ics));
    } else {
      vi.mocked(planHttp)
        .mockResolvedValueOnce(response(multistatus(prop('/', '<c:calendar-home-set><d:href>https://p39-caldav.icloud.com/demo/calendars/</d:href></c:calendar-home-set>')), 207))
        .mockResolvedValueOnce(response(multistatus(prop(sourceUrl, '<d:displayname>Demo</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>')), 207))
        .mockResolvedValue(response(multistatus(prop(sourceUrl + 'one.ics', '<c:calendar-data><![CDATA[' + ics + ']]></c:calendar-data>')), 207));
    }
    const { id } = await connectCalendar(userId, {
      opId: 'connect-' + provider, provider, name: 'Testkalender', zone: 'UTC',
      url: provider === 'ics' ? 'webcal://calendar.example.invalid/feed.ics' : 'https://caldav.icloud.com',
      ...(provider === 'caldav' ? { username: 'demo@example.invalid', password: 'not-a-real-password' } : {}),
    });
    const [source] = await db.select().from(planSource).where(eq(planSource.connectionId, id));
    expect(source?.enabled).toBe(false);
    await updateSource(userId, source!.id, {
      opId: 'enable-' + provider, expectedVersion: source!.version,
      enabled: true, display: 'details', blocksTime: true,
      allDayPolicy: 'provider', useBuffer: true, color: source!.color, zone: source!.zone,
    });
    expect(await syncNextCalendar()).toBe(true);
    const [saved] = await db.select().from(planSource).where(eq(planSource.id, source!.id));
    expect(saved?.error).toBeNull();
    expect(saved?.health).toBe('ready');
    expect(saved?.checkedAt).toBeInstanceOf(Date);
    expect(saved?.occurrences).toHaveLength(6);
    expect(new Set(saved!.occurrences.map(e => e.key)).size).toBe(6);
    expect(saved!.occurrences.filter(e => e.recurrenceKey)).toHaveLength(3);
    expect(saved!.occurrences.find(e => e.title === 'Ganztag')?.startDay).toBeTruthy();
    const point = saved!.occurrences.find(e => e.title === 'Zeitpunkt');
    expect(point).toMatchObject({ busy: false, incomplete: false });
    expect(point?.start).toBe(point?.end);
    expect(saved!.occurrences.find(e => e.title === 'Expliziter Zeitpunkt')).toMatchObject({ busy: false, incomplete: false });
    const from = new Date().toISOString().slice(0, 10);
    const to = new Date(Date.parse(from) + 86400000).toISOString().slice(0, 10);
    const view = await timeline(userId, from, to, 'UTC');
    expect(view.items.find(e => e.title === 'Zeitpunkt')?.start).toBe(from + 'T00:00:00.000Z');
    expect(view.warnings).toEqual([]);
    if (provider === 'caldav') expect(vi.mocked(planHttp).mock.calls.at(-1)?.[1]?.method).toBe('REPORT');
  });
});
