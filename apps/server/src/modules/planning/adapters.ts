import ICAL from 'ical.js';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose';
import {
  planAddDays,
  planLocal,
  planZonedTimes,
  planZoneValid,
  type PlanOccurrence,
  type PlanProvider,
} from '@werft/domain';
import { microsoftApp } from '../../platform/oauthApps.js';
import { planHttp, planningFail, PlanningError, planSafeLink, type PlanHttpResponse } from './security.js';

export interface CalendarApplication {
  clientId: string;
  clientSecret: string;
  tenant: string;
}
export interface CalendarSecret {
  oauth?: CalendarApplication;
  url?: string;
  username?: string;
  password?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  zone: string;
}
export interface CalendarDiscovery {
  id: string;
  name: string;
  color: string;
  zone: string;
}
export interface CalendarRuntime {
  oauth?: CalendarApplication;
  googleId?: string;
  googleSecret?: string;
  microsoftId?: string;
  microsoftSecret?: string;
  allowHosts: string[];
  redirectUri: string;
}
export type SourceFetch = { items: PlanOccurrence[]; sync: Record<string, string> };
const arr = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
function ensure(r: PlanHttpResponse): void {
  if (r.status === 401) throw new PlanningError(401, 'reauth', 'Bitte den Kalenderzugang erneuern.');
  if (r.status === 429)
    throw new PlanningError(429, 'rate_limit', 'Der Kalenderanbieter begrenzt die Abrufe.', {
      retryAfter: Math.max(30, Number(r.headers['retry-after']) || 300),
    });
  if (r.status === 403) {
    if (/rateLimit|quota|throttl/i.test(r.body))
      throw new PlanningError(429, 'rate_limit', 'Der Kalenderanbieter begrenzt die Abrufe.');
    throw new PlanningError(403, 'access_revoked', 'Der Zugriff auf diesen Kalender wurde entzogen.');
  }
  if (r.status < 200 || r.status >= 300)
    throw new PlanningError(502, 'source_error', 'Der Kalender konnte nicht vollständig abgerufen werden.');
}
function json<T>(r: PlanHttpResponse): T {
  ensure(r);
  try {
    return JSON.parse(r.body) as T;
  } catch {
    return planningFail('invalid_source', 'Ungültige Antwort des Kalenderanbieters.', 502);
  }
}
const basic = (s: CalendarSecret) =>
  'Basic ' + Buffer.from(`${s.username ?? ''}:${s.password ?? ''}`).toString('base64');
function emptyOccurrence(key: string, zone: string): PlanOccurrence {
  return {
    key,
    uid: null,
    recurrenceKey: null,
    title: 'Belegt',
    start: null,
    end: null,
    startDay: null,
    endDay: null,
    busy: true,
    cancelled: false,
    declined: false,
    location: null,
    url: null,
    zone,
  };
}
const xmlEscape = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** RFC-Parser mit begrenzter Expansion. Lokale IANA-Zeiten nie in der Serverzone interpretieren. */
export function parseCalendar(body: string, zone: string, from: string, to: string, account = ''): PlanOccurrence[] {
  if (body.length > 10 * 1024 * 1024 || !/^\s*BEGIN:VCALENDAR/i.test(body))
    return planningFail('invalid_calendar', 'Die Antwort ist kein gültiges Kalender-Abonnement.', 502);
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(body));
  } catch {
    return planningFail('invalid_calendar', 'Kalenderdaten konnten nicht gelesen werden.', 502);
  }
  const components = root.getAllSubcomponents('vevent');
  const items = new Map<string, PlanOccurrence>();
  const started = Date.now();
  let iterations = 0;
  const instant = (t: ICAL.Time, event: ICAL.Event, property = 'dtstart'): string => {
    const hint = String((event.component.getFirstProperty(property) ?? event.component.getFirstProperty('dtstart'))?.getParameter('tzid') ?? zone);
    if (t.zone.tzid === 'UTC') return t.toJSDate().toISOString();
    const z = t.zone.tzid === 'floating' ? hint : t.zone.tzid;
    if (planZoneValid(z)) {
      const match = planZonedTimes(t.toString().slice(0, 10), t.toString().slice(11, 16), z)[0];
      if (!match)
        return planningFail('invalid_local_time', 'Ein Kalendertermin liegt in einer ungültigen Ortszeit.', 502);
      return new Date(Date.parse(match) + t.second * 1000).toISOString();
    }
    if (root.getAllSubcomponents('vtimezone').some((c) => c.getFirstPropertyValue('tzid') === z))
      return t.toJSDate().toISOString();
    return planningFail('unknown_timezone', 'Eine Zeitzone dieses Kalenders ist unbekannt.', 502);
  };
  const emit = (event: ICAL.Event, start: ICAL.Time, end: ICAL.Time, recurrence: string | null) => {
    // Der Schlüssel wird im jsonb-Snapshot gespeichert: PostgreSQL verbietet NUL.
    // Ein JSON-Tupel erhält UID und Wiederholung eindeutig, auch mit Sonderzeichen.
    const key = JSON.stringify([event.uid, recurrence]);
    if (!event.uid) return planningFail('invalid_calendar', 'Ein Kalendertermin hat keine stabile Kennung.', 502);
    const o = emptyOccurrence(key, zone);
    o.uid = event.uid;
    o.recurrenceKey = recurrence;
    o.title = String(event.summary || 'Belegt').slice(0, 500);
    o.cancelled = String(event.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED';
    o.busy = String(event.component.getFirstPropertyValue('transp')).toUpperCase() !== 'TRANSPARENT';
    o.declined = event.component.getAllProperties('attendee').some(
      (p) =>
        String(p.getFirstValue())
          .replace(/^mailto:/i, '')
          .toLowerCase() === account.toLowerCase() && String(p.getParameter('partstat')).toUpperCase() === 'DECLINED',
    );
    o.location = String(event.component.getFirstPropertyValue('location') ?? '').slice(0, 500) || null;
    o.url = planSafeLink(String(event.component.getFirstPropertyValue('url') ?? ''));
    if (start.isDate) {
      o.startDay = start.toString().slice(0, 10);
      o.endDay = end.toString().slice(0, 10);
      if (o.endDay <= o.startDay) o.endDay = planAddDays(o.startDay, 1);
      if (o.startDay >= to || o.endDay <= from) return;
    } else {
      o.start = instant(start, event);
      // RFC 5545 §3.6.1: Ohne DTEND/DURATION ist ein DATE-TIME-Termin ein Zeitpunkt.
      // Kein unbekannter Zeitraum und keine erfundene Belegung oder Pufferzeit.
      const point = !event.component.hasProperty('dtend') && !event.component.hasProperty('duration');
      o.end = point ? o.start : instant(end, event, 'dtend');
      // iCloud exportiert auch DTEND = DTSTART: eindeutig null Minuten, als Zeitpunkt behandeln.
      o.incomplete = Date.parse(o.end) < Date.parse(o.start);
      if (o.end === o.start) o.busy = false;
      if (o.start.slice(0, 10) > planAddDays(to, 1) || o.end.slice(0, 10) < planAddDays(from, -1)) return;
    }
    items.set(key, o);
    if (items.size > 50000) return planningFail('source_too_large', 'Dieser Kalender enthält zu viele Vorkommen.', 502);
  };
  try {
    for (const component of components) {
      const e = new ICAL.Event(component);
      if (e.isRecurrenceException()) continue;
      if (!component.getFirstProperty('dtstart')) {
        if (String(component.getFirstPropertyValue('status')) === 'CANCELLED') continue;
        throw new Error();
      }
      if (!e.isRecurring()) {
        emit(e, e.startDate, e.endDate, null);
        continue;
      }
      const iterator = e.iterator();
      let next: ICAL.Time | null;
      while ((next = iterator.next())) {
        if (++iterations > 250000 || Date.now() - started > 4000)
          return planningFail(
            'expansion_limit',
            'Die Kalender-Serie ist zu umfangreich. Der Stand bleibt unvollständig.',
            502,
          );
        if (next.toString().slice(0, 10) > planAddDays(to, 2)) break;
        const detail = e.getOccurrenceDetails(next);
        emit(detail.item, detail.startDate, detail.endDate, next.toString());
      }
    }
    // Verschobene Ausnahmen können aus einem außerhalb liegenden Ursprung ins Fenster wandern.
    for (const component of components) {
      const e = new ICAL.Event(component);
      if (e.isRecurrenceException() && component.getFirstProperty('dtstart'))
        emit(e, e.startDate, e.endDate, e.recurrenceId.toString());
    }
  } catch (err) {
    if (err instanceof PlanningError) throw err;
    return planningFail('invalid_calendar', 'Eine Kalender-Serie konnte nicht vollständig verarbeitet werden.', 502);
  }
  return [...items.values()];
}

function davOriginAllowed(target: URL, initial: URL) {
  return (
    target.protocol === 'https:' &&
    !target.username &&
    !target.password &&
    (target.origin === initial.origin ||
      (initial.hostname === 'caldav.icloud.com' &&
        /^p[0-9]+-caldav[.]icloud[.]com$/.test(target.hostname) &&
        !target.port))
  );
}
interface DavProps {
  displayname?: string;
  resourcetype?: { calendar?: unknown };
  'calendar-home-set'?: { href?: string };
  'current-user-principal'?: { href?: string };
  'calendar-data'?: string;
  'calendar-color'?: string;
}
interface DavResponse {
  href?: string;
  propstat?: { status?: string; prop?: DavProps } | { status?: string; prop?: DavProps }[];
}
function davParse(r: PlanHttpResponse): DavResponse[] {
  ensure(r);
  if (/<!DOCTYPE|<!ENTITY/i.test(r.body) || XMLValidator.validate(r.body) !== true)
    return planningFail('invalid_xml', 'Ungültige Kalenderantwort.', 502);
  const parsed = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, processEntities: true }).parse(
    r.body,
  ) as { multistatus?: { response?: DavResponse | DavResponse[] } };
  return arr(parsed.multistatus?.response);
}
function davProps(r: DavResponse): DavProps {
  return Object.assign(
    {},
    ...arr(r.propstat)
      .filter((p) => / 200 /.test(p.status ?? ''))
      .map((p) => p.prop ?? {}),
  ) as DavProps;
}
async function davRequest(
  url: string,
  secret: CalendarSecret,
  runtime: CalendarRuntime,
  body: string,
  depth = '0',
  method = 'PROPFIND',
) {
  return davParse(
    await planHttp(url, {
      method,
      headers: { authorization: basic(secret), 'content-type': 'application/xml; charset=utf-8', depth },
      body,
      allowHosts: runtime.allowHosts,
    }),
  );
}
export async function discoverCalendar(
  provider: PlanProvider,
  secret: CalendarSecret,
  runtime: CalendarRuntime,
): Promise<CalendarDiscovery[]> {
  if (provider === 'ics') {
    const r = await planHttp(secret.url!, { allowHosts: runtime.allowHosts });
    ensure(r);
    parseCalendar(
      r.body,
      secret.zone,
      planLocal(Date.now(), secret.zone).day,
      planAddDays(planLocal(Date.now(), secret.zone).day, 1),
    );
    return [{ id: 'feed', name: 'Kalender-Abo', color: '#79569c', zone: secret.zone }];
  }
  if (provider === 'caldav') {
    const prop =
      '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:current-user-principal/><c:calendar-home-set/><d:displayname/><d:resourcetype/></d:prop></d:propfind>';
    const endpoint = secret.url!;
    let current = endpoint;
    let rows = await davRequest(current, secret, runtime, prop);
    let props = davProps(rows[0] ?? {});
    const safe = (href: string) => {
      const u = new URL(href, current);
      if (!davOriginAllowed(u, new URL(endpoint)))
        return planningFail(
          'unsafe_discovery',
          'Kalender-Discovery verweist auf einen anderen Server. Bitte dessen direkte Adresse verwenden.',
        );
      return u.href;
    };
    if (!props['calendar-home-set']?.href && props['current-user-principal']?.href) {
      current = safe(props['current-user-principal'].href);
      rows = await davRequest(current, secret, runtime, prop);
      props = davProps(rows[0] ?? {});
    }
    if (props['calendar-home-set']?.href) current = safe(props['calendar-home-set'].href);
    rows = await davRequest(current, secret, runtime, prop, '1');
    return rows
      .filter((r) => {
        const p = davProps(r);
        return p.resourcetype && 'calendar' in p.resourcetype;
      })
      .map((r) => {
        const p = davProps(r);
        return {
          id: safe(r.href ?? ''),
          name: String(p.displayname ?? 'Kalender'),
          color: '#79569c',
          zone: secret.zone,
        };
      });
  }
  const headers = { authorization: `Bearer ${secret.accessToken}` };
  const result: CalendarDiscovery[] = [];
  let url =
    provider === 'google'
      ? 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250'
      : 'https://graph.microsoft.com/v1.0/me/calendars?$top=100';
  for (let pages = 0; url && pages < 100; pages++) {
    if (provider === 'google') {
      const data = json<{
        items?: { id: string; summary?: string; backgroundColor?: string; timeZone?: string }[];
        nextPageToken?: string;
      }>(await planHttp(url, { headers }));
      for (const c of data.items ?? [])
        result.push({
          id: c.id,
          name: c.summary ?? 'Kalender',
          color: /^#[0-9a-f]{6}$/i.test(c.backgroundColor ?? '') ? c.backgroundColor! : '#426aa8',
          zone: planZoneValid(c.timeZone ?? '') ? c.timeZone! : secret.zone,
        });
      url = data.nextPageToken
        ? `https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250&pageToken=${encodeURIComponent(data.nextPageToken)}`
        : '';
    } else {
      const data = json<{ value?: { id: string; name: string; hexColor?: string }[]; '@odata.nextLink'?: string }>(
        await planHttp(url, { headers }),
      );
      for (const c of data.value ?? [])
        result.push({
          id: c.id,
          name: c.name,
          color: /^#[0-9a-f]{6}$/i.test(c.hexColor ?? '') ? c.hexColor! : '#426aa8',
          zone: secret.zone,
        });
      url = trustedProviderLink(data['@odata.nextLink'], provider);
    }
    if (result.length > 5000) return planningFail('source_too_large', 'Zu viele Kalender in diesem Konto.', 502);
  }
  if (url) return planningFail('source_too_large', 'Kalenderliste ist unvollständig.', 502);
  return result;
}
function trustedProviderLink(url: string | undefined, provider: PlanProvider): string {
  if (!url) return '';
  const u = new URL(url);
  const host = provider === 'google' ? 'www.googleapis.com' : 'graph.microsoft.com';
  if (u.protocol !== 'https:' || u.hostname !== host || u.username || u.password)
    return planningFail('unsafe_provider_url', 'Ungültiger Folgelink des Anbieters.', 502);
  return u.href;
}

interface GoogleEvent {
  id: string;
  iCalUID?: string;
  summary?: string;
  status?: string;
  transparency?: string;
  location?: string;
  htmlLink?: string;
  originalStartTime?: { date?: string; dateTime?: string };
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
  /** F10 (ADR 0292): 'outOfOffice' counts as an absence in capacity planning */
  eventType?: string;
}
interface MicrosoftEvent {
  id: string;
  iCalUId?: string;
  subject?: string;
  isCancelled?: boolean;
  showAs?: string;
  isAllDay?: boolean;
  start?: { dateTime: string; timeZone: string };
  end?: { dateTime: string; timeZone: string };
  location?: { displayName?: string };
  webLink?: string;
  responseStatus?: { response?: string };
}
export function googleOccurrence(e: GoogleEvent, zone: string): PlanOccurrence {
  const o = emptyOccurrence(e.id, zone);
  o.uid = e.iCalUID ?? null;
  o.title = e.summary?.slice(0, 500) || 'Belegt';
  o.recurrenceKey = e.originalStartTime?.dateTime ?? e.originalStartTime?.date ?? null;
  o.cancelled = e.status === 'cancelled';
  o.busy = e.transparency !== 'transparent';
  if (e.eventType === 'outOfOffice') o.away = true;
  o.declined = !!e.attendees?.some((a) => a.self && a.responseStatus === 'declined');
  o.start = e.start?.dateTime ?? null;
  o.end = e.end?.dateTime ?? null;
  o.startDay = e.start?.date ?? null;
  o.endDay = e.end?.date ?? null;
  o.location = e.location?.slice(0, 500) ?? null;
  o.url = planSafeLink(e.htmlLink);
  o.incomplete =
    !o.cancelled &&
    !(
      (o.start && o.end && Date.parse(o.end) > Date.parse(o.start)) ||
      (o.startDay && o.endDay && o.endDay > o.startDay)
    );
  return o;
}
export function microsoftOccurrence(e: MicrosoftEvent, zone: string): PlanOccurrence {
  const o = emptyOccurrence(e.id, zone);
  o.uid = e.iCalUId ?? null;
  o.title = e.subject?.slice(0, 500) || 'Belegt';
  o.cancelled = !!e.isCancelled;
  o.busy = e.showAs !== 'free' && e.showAs !== 'workingElsewhere';
  if (e.showAs === 'oof') o.away = true;
  o.declined = e.responseStatus?.response === 'declined';
  o.location = e.location?.displayName?.slice(0, 500) ?? null;
  o.url = planSafeLink(e.webLink);
  const at = (v: MicrosoftEvent['start']) => {
    if (!v) return null;
    if (v.timeZone === 'UTC') return new Date(v.dateTime.replace(/Z$/, '') + 'Z').toISOString();
    if (!planZoneValid(v.timeZone)) return planningFail('unknown_timezone', 'Unbekannte Zeitzone des Anbieters.', 502);
    return planZonedTimes(v.dateTime.slice(0, 10), v.dateTime.slice(11, 16), v.timeZone)[0] ?? null;
  };
  if (e.isAllDay) {
    o.startDay = e.start?.dateTime.slice(0, 10) ?? null;
    o.endDay = e.end?.dateTime.slice(0, 10) ?? null;
  } else {
    o.start = at(e.start);
    o.end = at(e.end);
  }
  o.incomplete =
    !o.cancelled &&
    !(
      (o.start && o.end && Date.parse(o.end) > Date.parse(o.start)) ||
      (o.startDay && o.endDay && o.endDay > o.startDay)
    );
  return o;
}
export async function fetchCalendar(
  provider: PlanProvider,
  secret: CalendarSecret,
  runtime: CalendarRuntime,
  source: { externalId: string; zone: string },
  from: string,
  to: string,
  sync: Record<string, string>,
  previous: PlanOccurrence[],
  account: string,
): Promise<SourceFetch> {
  if (provider === 'ics') {
    const headers: Record<string, string> = {};
    // Alte Snapshots einmal neu normalisieren, auch wenn der Anbieter unverändert meldet.
    const cacheCurrent = sync.parser === '2';
    if (cacheCurrent && sync.etag) headers['if-none-match'] = sync.etag;
    if (cacheCurrent && sync.modified) headers['if-modified-since'] = sync.modified;
    const r = await planHttp(secret.url!, { headers, allowHosts: runtime.allowHosts });
    if (r.status === 304 && cacheCurrent) return { items: previous, sync };
    ensure(r);
    return {
      items: parseCalendar(r.body, source.zone, from, to, account),
      sync: { parser: '2', etag: r.headers.etag ?? '', modified: r.headers['last-modified'] ?? '' },
    };
  }
  if (provider === 'caldav') {
    const stamp = (d: string) => d.replace(/-/g, '') + 'T000000Z';
    const body = `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(planAddDays(from, -1))}" end="${stamp(planAddDays(to, 1))}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
    if (!davOriginAllowed(new URL(source.externalId), new URL(secret.url!)))
      return planningFail('unsafe_discovery', 'Abweichender Kalenderserver.', 502);
    const rows = await davRequest(source.externalId, secret, runtime, body, '1', 'REPORT');
    const items: PlanOccurrence[] = [];
    for (const r of rows) {
      const p = davProps(r);
      if (!p['calendar-data'])
        return planningFail('partial_calendar', 'Ein Teil des Kalenders konnte nicht gelesen werden.', 502);
      items.push(...parseCalendar(p['calendar-data'], source.zone, from, to, account));
      if (items.length > 50000) return planningFail('source_too_large', 'Kalender enthält zu viele Termine.', 502);
    }
    return { items, sync: {} };
  }
  const google = provider === 'google';
  const headers = {
    authorization: `Bearer ${secret.accessToken}`,
    Prefer: 'outlook.timezone="UTC", IdType="ImmutableId"',
  };
  const base = google
    ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(source.externalId)}/events`
    : `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(source.externalId)}/calendarView`;
  const window = `${from}/${to}`;
  const incremental = google && sync.window === window && !!sync.token;
  const items = new Map((incremental ? previous : []).map((e) => [e.key, e]));
  let token = '';
  let url = google
    ? `${base}?singleEvents=true&maxResults=2500&${incremental ? `syncToken=${encodeURIComponent(sync.token!)}` : `timeMin=${encodeURIComponent(planAddDays(from, -1) + 'T00:00:00Z')}&timeMax=${encodeURIComponent(planAddDays(to, 1) + 'T00:00:00Z')}`}`
    : `${base}?startDateTime=${from}T00:00:00Z&endDateTime=${to}T00:00:00Z&$top=1000`;
  for (let pages = 0; url && pages < 200; pages++) {
    const r = await planHttp(url, { headers });
    if (r.status === 410 && incremental)
      return fetchCalendar(provider, secret, runtime, source, from, to, {}, [], account);
    if (google) {
      const data = json<{ items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }>(r);
      for (const e of data.items ?? []) {
        if (e.status === 'cancelled') items.delete(e.id);
        else items.set(e.id, googleOccurrence(e, source.zone));
      }
      token = data.nextSyncToken ?? token;
      const u = new URL(url);
      if (data.nextPageToken) u.searchParams.set('pageToken', data.nextPageToken);
      url = data.nextPageToken ? u.href : '';
    } else {
      const data = json<{ value?: MicrosoftEvent[]; '@odata.nextLink'?: string }>(r);
      for (const e of data.value ?? []) items.set(e.id, microsoftOccurrence(e, source.zone));
      url = trustedProviderLink(data['@odata.nextLink'], provider);
    }
    if (items.size > 50000) return planningFail('source_too_large', 'Dieser Kalender enthält zu viele Termine.', 502);
  }
  if (url) return planningFail('partial_calendar', 'Kalender konnte nicht vollständig geladen werden.', 502);
  return { items: [...items.values()], sync: google ? { token, window } : { window } };
}

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const microsoftKeys = createRemoteJWKSet(new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys'));
export function oauthConfig(provider: 'google' | 'microsoft', runtime: CalendarRuntime) {
  const google = provider === 'google';
  const clientId = runtime.oauth?.clientId ?? (google ? runtime.googleId : runtime.microsoftId);
  const clientSecret = runtime.oauth?.clientSecret ?? (google ? runtime.googleSecret : runtime.microsoftSecret);
  const tenant = runtime.oauth?.tenant ?? microsoftApp()?.tenant ?? 'common';
  if (!/^(common|organizations|consumers|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(tenant))
    planningFail('invalid_tenant', 'Bitte eine gültige Microsoft-Tenant-ID oder common, organizations, consumers angeben.');
  if (!clientId || !clientSecret)
    return planningFail('provider_unconfigured', 'Dieser Kalenderanbieter ist noch nicht eingerichtet.', 503);
  return {
    clientId,
    clientSecret,
    authorize: google
      ? 'https://accounts.google.com/o/oauth2/v2/auth'
      : `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    token: google
      ? 'https://oauth2.googleapis.com/token'
      : `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scope: google
      ? 'openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly'
      : 'openid email profile offline_access Calendars.Read Calendars.Read.Shared',
  };
}
export async function exchangeCalendar(
  provider: 'google' | 'microsoft',
  runtime: CalendarRuntime,
  form: Record<string, string>,
) {
  const cfg = oauthConfig(provider, runtime);
  const response = await planHttp(cfg.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...form, client_id: cfg.clientId, client_secret: cfg.clientSecret }).toString(),
  });
  if (response.status === 400 && /"error"\s*:\s*"invalid_grant"/.test(response.body))
    planningFail('reauth', 'Der Kalenderzugang ist abgelaufen oder wurde widerrufen. Bitte erneut verbinden.', 401);
  const token = json<{ access_token: string; refresh_token?: string; expires_in: number; id_token?: string }>(response);
  if (!token.access_token || !Number.isFinite(token.expires_in) || token.expires_in <= 0)
    planningFail('invalid_token_response', 'Der Anbieter hat keinen gültigen Kalenderzugang geliefert.', 502);
  return token;
}
export async function calendarIdentity(
  provider: 'google' | 'microsoft',
  runtime: CalendarRuntime,
  token: string,
  nonce: string,
) {
  const cfg = oauthConfig(provider, runtime);
  let issuer: string | string[] = ['https://accounts.google.com', 'accounts.google.com'];
  if (provider === 'microsoft') {
    const tid = decodeJwt(token).tid;
    if (typeof tid !== 'string' || !/^[a-f0-9-]{36}$/i.test(tid))
      return planningFail('invalid_identity', 'Ungültige Kontoidentität.');
    issuer = `https://login.microsoftonline.com/${tid}/v2.0`;
  }
  const { payload } = await jwtVerify(token, provider === 'google' ? googleKeys : microsoftKeys, {
    audience: cfg.clientId,
    issuer,
  });
  if (provider === 'microsoft') {
    const tenant = runtime.oauth?.tenant ?? microsoftApp()?.tenant ?? 'common';
    const tid = String(payload.tid ?? '').toLowerCase();
    const consumer = tid === '9188040d-6c67-4c5b-b112-36a304b66dad';
    if ((tenant === 'organizations' && consumer) || (tenant === 'consumers' && !consumer) ||
        (!['common', 'organizations', 'consumers'].includes(tenant) && tid !== tenant.toLowerCase()))
      return planningFail('wrong_tenant', 'Bitte ein Konto aus dem eingerichteten Microsoft-Tenant auswählen.');
  }
  if (payload.nonce !== nonce || !payload.sub)
    return planningFail('invalid_identity', 'Die Kalenderanmeldung passt nicht zu diesem Vorgang.');
  return {
    identity: `${payload.iss}/${provider === 'microsoft' && typeof payload.oid === 'string' ? payload.oid : payload.sub}`,
    legacyIdentity: `${payload.iss}/${payload.sub}`,
    account: String(payload.email ?? payload.preferred_username ?? payload.name ?? 'Kalenderkonto').slice(0, 200),
  };
}
