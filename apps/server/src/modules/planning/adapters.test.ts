import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('./security.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./security.js')>()),
  planHttp: vi.fn(),
}));
import { parseCalendar, googleOccurrence, microsoftOccurrence, fetchCalendar } from './adapters.js';
import { planHttp } from './security.js';
const calendar = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const runtime = { allowHosts: [], redirectUri: 'https://app.example/callback' };
const secret = { zone: 'Europe/Berlin', accessToken: 'test', url: 'https://calendar.example/feed.ics' };
const response = (body: unknown, status = 200) => ({
  status,
  headers: {},
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
beforeEach(() => vi.mocked(planHttp).mockReset());
describe('Kalendernormalisierung', () => {
  it('liest UTC und escapte Titel ohne HTML-Ausführung', () => {
    const [e] = parseCalendar(
      calendar(event('UID:a', 'DTSTART:20261103T090000Z', 'DTEND:20261103T100000Z', 'SUMMARY:Hallo\\, <script>')),
      'Europe/Berlin',
      '2026-11-01',
      '2026-12-01',
    );
    expect(e?.start).toBe('2026-11-03T09:00:00.000Z');
    expect(e?.title).toBe('Hallo, <script>');
  });
  it('wertet Floating-Zeiten in der gewählten Kalenderzone aus', () => {
    const [e] = parseCalendar(
      calendar(event('UID:a', 'DTSTART:20261103T090000', 'DTEND:20261103T100000')),
      'Europe/Berlin',
      '2026-11-01',
      '2026-12-01',
    );
    expect(e?.start).toBe('2026-11-03T08:00:00.000Z');
  });
  it('erhält exklusive Ganztagsgrenzen', () => {
    const [e] = parseCalendar(
      calendar(event('UID:a', 'DTSTART;VALUE=DATE:20261103', 'DTEND;VALUE=DATE:20261105')),
      'UTC',
      '2026-11-01',
      '2026-12-01',
    );
    expect(e).toMatchObject({ start: null, startDay: '2026-11-03', endDay: '2026-11-05' });
  });
  it('expandiert RRULE, EXDATE und verschobene Ausnahmen genau einmal', () => {
    const data = calendar(
      event(
        'UID:a',
        'DTSTART:20261103T090000Z',
        'DTEND:20261103T100000Z',
        'RRULE:FREQ=DAILY;COUNT=3',
        'EXDATE:20261104T090000Z',
      ),
      event(
        'UID:a',
        'RECURRENCE-ID:20261105T090000Z',
        'DTSTART:20261105T110000Z',
        'DTEND:20261105T120000Z',
        'SUMMARY:Verschoben',
      ),
    );
    const events = parseCalendar(data, 'UTC', '2026-11-01', '2026-12-01');
    expect(events).toHaveLength(2);
    expect(events.find((e) => e.title === 'Verschoben')?.start).toBe('2026-11-05T11:00:00.000Z');
  });
  it('markiert transparente, abgesagte und abgelehnte Termine', () => {
    const [e] = parseCalendar(
      calendar(
        event(
          'UID:a',
          'DTSTART:20261103T090000Z',
          'DTEND:20261103T100000Z',
          'STATUS:CANCELLED',
          'TRANSP:TRANSPARENT',
          'ATTENDEE;PARTSTAT=DECLINED:mailto:me@example.com',
        ),
      ),
      'UTC',
      '2026-11-01',
      '2026-12-01',
      'me@example.com',
    );
    expect(e).toMatchObject({ cancelled: true, busy: false, declined: true });
  });
  it('bricht bei ungültigen Feeds und unbekannten Zeitzonen sichtbar ab', () => {
    expect(() => parseCalendar('<html>login</html>', 'UTC', '2026-11-01', '2026-12-01')).toThrow();
    expect(() =>
      parseCalendar(
        calendar(event('UID:a', 'DTSTART;TZID=No/SuchZone:20261103T090000', 'DTEND;TZID=No/SuchZone:20261103T100000')),
        'UTC',
        '2026-11-01',
        '2026-12-01',
      ),
    ).toThrow();
  });
  it('akzeptiert RFC-konforme Zeitpunkte ohne Endzeit', () => {
    const [e] = parseCalendar(calendar(event('UID:a', 'DTSTART:20261103T090000Z')), 'UTC', '2026-11-01', '2026-12-01');
    expect(e).toMatchObject({ start: '2026-11-03T09:00:00.000Z', end: '2026-11-03T09:00:00.000Z', incomplete: false, busy: false });
  });
  it('übernimmt Zeitpunkte mit Zeitzone und als Serie ohne Belegungsdauer', () => {
    const entries = parseCalendar(calendar(event('UID:point', 'DTSTART;TZID=America/New_York:20261103T090000', 'RRULE:FREQ=DAILY;COUNT=2')), 'UTC', '2026-11-01', '2026-12-01');
    expect(entries).toHaveLength(2);
    expect(entries[0]?.start).toBe('2026-11-03T14:00:00.000Z');
    for (const e of entries) {
      expect(e.end).toBe(e.start);
      expect(e.busy).toBe(false);
      expect(e.incomplete).toBe(false);
    }
  });
  it('berechnet DURATION in der DTSTART-Zeitzone statt in der Kalenderzone', () => {
    const [e] = parseCalendar(calendar(event('UID:duration', 'DTSTART;TZID=America/New_York:20261103T090000', 'DURATION:PT1H')), 'UTC', '2026-11-01', '2026-12-01');
    expect(e).toMatchObject({ start: '2026-11-03T14:00:00.000Z', end: '2026-11-03T15:00:00.000Z', busy: true, incomplete: false });
  });
  it.each(['DTEND:20261103T090000Z', 'DURATION:PT0S'])('importiert explizite Nulldauer %s als Zeitpunkt', (end) => {
    const [e] = parseCalendar(calendar(event('UID:point', 'DTSTART:20261103T090000Z', end)), 'UTC', '2026-11-01', '2026-12-01');
    expect(e).toMatchObject({ start: '2026-11-03T09:00:00.000Z', end: '2026-11-03T09:00:00.000Z', incomplete: false, busy: false });
  });
  it.each(['20261103T080000Z'])('meldet ein explizites Ende vor dem Beginn %s weiterhin', (end) => {
    const [e] = parseCalendar(calendar(event('UID:invalid', 'DTSTART:20261103T090000Z', 'DTEND:' + end)), 'UTC', '2026-11-01', '2026-12-01');
    expect(e?.incomplete).toBe(true);
  });
  it('interpretiert einen leeren gültigen Kalender als leer', () =>
    expect(parseCalendar(calendar(), 'UTC', '2026-11-01', '2026-12-01')).toEqual([]));
  it('erhält Google-Datum und Kennung und verwirft unsichere Links', () => {
    expect(
      googleOccurrence(
        {
          id: 'g',
          iCalUID: 'u',
          start: { date: '2026-11-03' },
          end: { date: '2026-11-04' },
          htmlLink: 'javascript:alert(1)',
        },
        'UTC',
      ),
    ).toMatchObject({ key: 'g', uid: 'u', startDay: '2026-11-03', url: null, incomplete: false });
  });
  it('markiert Graph workingElsewhere als frei und abgelehnte Einladungen', () => {
    expect(
      microsoftOccurrence(
        {
          id: 'm',
          showAs: 'workingElsewhere',
          responseStatus: { response: 'declined' },
          start: { dateTime: '2026-11-03T09:00:00', timeZone: 'UTC' },
          end: { dateTime: '2026-11-03T10:00:00', timeZone: 'UTC' },
        },
        'UTC',
      ),
    ).toMatchObject({ busy: false, declined: true, start: '2026-11-03T09:00:00.000Z' });
  });
});
describe('Atomare Providerfenster', () => {
  it('liest alle Google-Seiten und übernimmt erst das finale Sync-Token', async () => {
    vi.mocked(planHttp)
      .mockResolvedValueOnce(
        response({
          items: [{ id: 'a', start: { date: '2026-11-03' }, end: { date: '2026-11-04' } }],
          nextPageToken: 'next',
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [{ id: 'b', start: { date: '2026-11-04' }, end: { date: '2026-11-05' } }],
          nextSyncToken: 'done',
        }),
      );
    const r = await fetchCalendar(
      'google',
      secret,
      runtime,
      { externalId: 'one', zone: 'UTC' },
      '2026-11-01',
      '2026-12-01',
      {},
      [],
      '',
    );
    expect(r.items).toHaveLength(2);
    expect(r.sync.token).toBe('done');
    expect(vi.mocked(planHttp).mock.calls[1]?.[0]).toContain('pageToken=next');
  });
  it('behandelt Teilfehler nicht als leeres erfolgreiches Ergebnis', async () => {
    vi.mocked(planHttp)
      .mockResolvedValueOnce(response({ items: [], nextPageToken: 'next' }))
      .mockResolvedValueOnce(response({}, 503));
    await expect(
      fetchCalendar(
        'google',
        secret,
        runtime,
        { externalId: 'one', zone: 'UTC' },
        '2026-11-01',
        '2026-12-01',
        {},
        [],
        '',
      ),
    ).rejects.toThrow();
  });
  it('entfernt abgesagte Vorkommen aus dem Delta', async () => {
    vi.mocked(planHttp).mockResolvedValue(
      response({ items: [{ id: 'a', status: 'cancelled' }], nextSyncToken: 'new' }),
    );
    const previous = [googleOccurrence({ id: 'a', start: { date: '2026-11-03' }, end: { date: '2026-11-04' } }, 'UTC')];
    const r = await fetchCalendar(
      'google',
      secret,
      runtime,
      { externalId: 'one', zone: 'UTC' },
      '2026-11-01',
      '2026-12-01',
      { token: 'old', window: '2026-11-01/2026-12-01' },
      previous,
      '',
    );
    expect(r.items).toEqual([]);
  });
  it('beginnt nach Google 410 mit vollständigem Abruf', async () => {
    vi.mocked(planHttp)
      .mockResolvedValueOnce(response({}, 410))
      .mockResolvedValueOnce(response({ items: [], nextSyncToken: 'fresh' }));
    const r = await fetchCalendar(
      'google',
      secret,
      runtime,
      { externalId: 'one', zone: 'UTC' },
      '2026-11-01',
      '2026-12-01',
      { token: 'old', window: '2026-11-01/2026-12-01' },
      [],
      '',
    );
    expect(r.sync.token).toBe('fresh');
    expect(vi.mocked(planHttp).mock.calls[1]?.[0]).toContain('timeMin=');
  });
  it('verweigert Graph-Folgelinks an fremde Hosts', async () => {
    vi.mocked(planHttp).mockResolvedValue(response({ value: [], '@odata.nextLink': 'https://evil.example/steal' }));
    await expect(
      fetchCalendar(
        'microsoft',
        secret,
        runtime,
        { externalId: 'one', zone: 'UTC' },
        '2026-11-01',
        '2026-12-01',
        {},
        [],
        '',
      ),
    ).rejects.toThrow();
    expect(planHttp).toHaveBeenCalledTimes(1);
  });
  it('liest alte ICS-Snapshots nach einer Parserkorrektur ohne Cache-Validator neu', async () => {
    vi.mocked(planHttp).mockResolvedValue(response(calendar(event('UID:point', 'DTSTART:20261103T090000Z', 'DTEND:20261103T090000Z'))));
    const r = await fetchCalendar('ics', secret, runtime, { externalId: 'feed', zone: 'UTC' }, '2026-11-01', '2026-12-01', { etag: 'old', modified: 'old' }, [], '');
    expect(vi.mocked(planHttp).mock.calls[0]?.[1]?.headers).toEqual({});
    expect(r.items[0]).toMatchObject({ incomplete: false, busy: false });
    expect(r.sync.parser).toBe('2');
  });
  it('erhält beim ICS-304 den geprüften Snapshot', async () => {
    vi.mocked(planHttp).mockResolvedValue(response('', 304));
    const previous = [googleOccurrence({ id: 'a', start: { date: '2026-11-03' }, end: { date: '2026-11-04' } }, 'UTC')];
    const r = await fetchCalendar(
      'ics',
      secret,
      runtime,
      { externalId: 'feed', zone: 'UTC' },
      '2026-11-01',
      '2026-12-01',
      { etag: 'one', parser: '2' },
      previous,
      '',
    );
    expect(r.items).toEqual(previous);
  });
});
