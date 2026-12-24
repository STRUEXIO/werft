/**
 * ADR 0231: Online-Teilnahme an Terminen. Erkennt bekannte Konferenzdienste am Link, damit statt einer langen Adresse
 * „Teams-Besprechung beitreten“ o. Ä. erscheinen kann. Nur http(s); alles andere ist kein Teilnahmelink.
 */
export interface MeetingLink {
  /** Anzeigename des Dienstes, z. B. „Microsoft Teams“; sonst der Hostname */
  provider: string;
  /** bekannter Dienst (sonst allgemeiner Link) */
  known: boolean;
  host: string;
}

const PROVIDERS: [RegExp, string][] = [
  [/(^|\.)teams\.(microsoft|live)\.com$/, 'Microsoft Teams'],
  [/(^|\.)zoom\.(us|com)$/, 'Zoom'],
  [/^meet\.google\.com$/, 'Google Meet'],
  [/(^|\.)webex\.com$/, 'Webex'],
  [/(^|\.)jit\.si$/, 'Jitsi'],
  [/(^|\.)gotomeet(ing)?\.(com|me)$/, 'GoTo Meeting'],
  [/(^|\.)whereby\.com$/, 'Whereby'],
  [/(^|\.)skype\.com$/, 'Skype'],
  [/(^|\.)bigbluebutton\.|(^|\.)bbb\./, 'BigBlueButton'],
  [/(^|\.)jitsi\./, 'Jitsi'],
];

/** Nur echte Web-Adressen gelten als Teilnahmelink */
export function onlineUrl(value: string | null | undefined): URL | null {
  const v = value?.trim();
  if (!v || /\s/.test(v)) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

export function meetingLink(value: string | null | undefined): MeetingLink | null {
  const u = onlineUrl(value);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const hit = PROVIDERS.find(([re]) => re.test(host));
  return { provider: hit?.[1] ?? host, known: !!hit, host };
}
