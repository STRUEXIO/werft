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
describe('Calendar normalization', () => {
  it('Reads UTC and escapte titles without HTML execution', () => {
    const [e] = parseCalendar(
      calendar(event('UID:a', 'DTSTART:20261103T090000Z', 'DTEND:20261103T100000Z', 'SUMMARY:Hallo\\, <script>')),
      'Europe/Berlin',
      '2026-11-01',
      '2026-12-01',
    );
    expect(e?.start).toBe('2026-11-03T09:00:00.000Z');
    expect(e?.title).toBe('Hallo, <script>');
  });
  it('evaluates floating times in the selected calendar zone', () => {
    const [e] = parseCalendar(
      calendar(event('UID:a', 'DTSTART:20261103T090000', 'DTEND:20261103T100000')),
      'Europe/Berlin',
      '2026-11-01',
      '2026-12-01',
    );
    expect(e?.start).toBe('2026-11-03T08:00:00.000Z');
  });
  it('Gets exclusive full-time limits', () => {
    const [e] = parseCalendar(
      calendar(event('UID:a', 'DTSTART;VALUE=DATE:20261103', 'DTEND;VALUE=DATE:20261105')),
      'UTC',
      '2026-11-01',
      '2026-12-01',
    );
    expect(e).toMatchObject({ start: null, startDay: '2026-11-03', endDay: '2026-11-05' });
  });
  it('Expands RRULE, EXDATE and postponed exceptions exactly once', () => {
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
  it('Marks transparent, cancelled and rejected dates', () => {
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
  it('Visibly breaks off for invalid feeds and unknown time zones', () => {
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
  it('Accepts RFC-compliant time points without end time', () => {
    const [e] = parseCalendar(calendar(event('UID:a', 'DTSTART:20261103T090000Z')), 'UTC', '2026-11-01', '2026-12-01');
    expect(e).toMatchObject({ start: '2026-11-03T09:00:00.000Z', end: '2026-11-03T09:00:00.000Z', incomplete: false, busy: false });
  });
  it('takes over times with time zone and as a series without occupancy period', () => {
    const entries = parseCalendar(calendar(event('UID:point', 'DTSTART;TZID=America/New_York:20261103T090000', 'RRULE:FREQ=DAILY;COUNT=2')), 'UTC', '2026-11-01', '2026-12-01');
    expect(entries).toHaveLength(2);
    expect(entries[0]?.start).toBe('2026-11-03T14:00:00.000Z');
    for (const e of entries) {
      expect(e.end).toBe(e.start);
      expect(e.busy).toBe(false);
      expect(e.incomplete).toBe(false);
    }
  });
  it('calculates DURATION in the DTSTART time zone instead of in the calendar zone', () => {
    const [e] = parseCalendar(calendar(event('UID:duration', 'DTSTART;TZID=America/New_York:20261103T090000', 'DURATION:PT1H')), 'UTC', '2026-11-01', '2026-12-01');
    expect(e).toMatchObject({ start: '2026-11-03T14:00:00.000Z', end: '2026-11-03T15:00:00.000Z', busy: true, incomplete: false });
  });
  it.each(['DTEND:20261103T090000Z', 'DURATION:PT0S'])('Imports explicit zero duration %s as time', (end) => {
    const [e] = parseCalendar(calendar(event('UID:point', 'DTSTART:20261103T090000Z', end)), 'UTC', '2026-11-01', '2026-12-01');
    expect(e).toMatchObject({ start: '2026-11-03T09:00:00.000Z', end: '2026-11-03T09:00:00.000Z', incomplete: false, busy: false });
  });
  it.each(['20261103T080000Z'])('continues to report an explicit end before the start %s', (end) => {
    const [e] = parseCalendar(calendar(event('UID:invalid', 'DTSTART:20261103T090000Z', 'DTEND:' + end)), 'UTC', '2026-11-01', '2026-12-01');
    expect(e?.incomplete).toBe(true);
  });
  it('interprets an empty valid calendar as empty', () =>
    expect(parseCalendar(calendar(), 'UTC', '2026-11-01', '2026-12-01')).toEqual([]));
  it('Gets Google date and identifier and discards insecure links', () => {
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
  it('Marks Graph workingElsewhere as free and rejected invitations', () => {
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
describe('Atomic provider windows', () => {
  it('Reads all Google pages and only takes over the final sync token', async () => {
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
  it('does not treat partial errors as an empty successful result', async () => {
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
  it('Removes cancelled deposits from the delta', async () => {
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
  it('Starts after Google 410 with full retrieval', async () => {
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
  it('denies graph follow-up links to foreign hosts', async () => {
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
  it('Reads old ICS snapshots after parser correction without cache validator', async () => {
    vi.mocked(planHttp).mockResolvedValue(response(calendar(event('UID:point', 'DTSTART:20261103T090000Z', 'DTEND:20261103T090000Z'))));
    const r = await fetchCalendar('ics', secret, runtime, { externalId: 'feed', zone: 'UTC' }, '2026-11-01', '2026-12-01', { etag: 'old', modified: 'old' }, [], '');
    expect(vi.mocked(planHttp).mock.calls[0]?.[1]?.headers).toEqual({});
    expect(r.items[0]).toMatchObject({ incomplete: false, busy: false });
    expect(r.sync.parser).toBe('2');
  });
  it('receives the tested snapshot on the ICS-304', async () => {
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
