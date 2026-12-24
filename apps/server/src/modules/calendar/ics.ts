/**
 * iCalendar (RFC 5545) für das Kalender-Abo: ganztägige Termine, CRLF, Zeilen gefaltet bei 75 Bytes, Text maskiert.
 */
export interface IcsEvent {
  uid: string;
  day: string; // YYYY-MM-DD
  summary: string;
  description?: string;
  url?: string;
  stamp: Date;
  /** ADR 0072: mehrtägig (letzter Tag einschließlich) */
  endDay?: string;
  /** ADR 0072: mit Uhrzeit (als UTC-Zeitpunkte) – dann gelten `day`/`endDay` nicht */
  startAt?: Date;
  endAt?: Date;
  location?: string | null;
  /** ADR 0231: Online-Teilnahme (RFC 7986 CONFERENCE) */
  conference?: { url: string; label: string } | null;
  cancelled?: boolean;
  /** Änderungszähler – Kalender übernehmen damit Verschiebungen und Absagen */
  sequence?: number;
  /** echter Termin (belegt Zeit) statt Aufgabenfrist */
  busy?: boolean;
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const compact = (day: string) => day.replaceAll('-', '');
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function nextDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Zeilen falten: höchstens 75 Bytes je Zeile, Fortsetzung beginnt mit einem Leerzeichen (UTF-8 nie zerteilen) */
export function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function toIcs(name: string, events: IcsEvent[]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Werft//Kalender-Abo//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(name)}`, 'X-PUBLISHED-TTL:PT1H'];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${stamp(e.stamp)}`,
      ...(e.startAt && e.endAt ? [`DTSTART:${stamp(e.startAt)}`, `DTEND:${stamp(e.endAt)}`] : [`DTSTART;VALUE=DATE:${compact(e.day)}`, `DTEND;VALUE=DATE:${compact(nextDay(e.endDay ?? e.day))}`]),
      ...(e.sequence !== undefined ? [`SEQUENCE:${e.sequence}`] : []),
      `SUMMARY:${esc(e.summary)}`,
      ...(e.location ? [`LOCATION:${esc(e.location)}`] : []),
      ...(e.conference ? [`CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO;LABEL=${esc(e.conference.label)}:${e.conference.url}`] : []),
      ...(e.description ? [`DESCRIPTION:${esc(e.description)}`] : []),
      ...(e.url ? [`URL:${e.url}`] : []),
      ...(e.cancelled ? ['STATUS:CANCELLED'] : []),
      e.busy && !e.cancelled ? 'TRANSP:OPAQUE' : 'TRANSP:TRANSPARENT',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
