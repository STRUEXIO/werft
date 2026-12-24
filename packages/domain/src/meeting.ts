/**
 * ADR 0231: Online participation in events. Recognizes known conference services by the link so that instead of
 * a long address, “Join Team Meeting” or similar can appear. http(s) only; everything else is not a
 * participation link.
 */
export interface MeetingLink {
  /** Service display name, such as “Microsoft Teams”; otherwise, the hostname */
  provider: string;
  /** known service (otherwise general link) */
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

/** Only real web addresses are considered as a participation link */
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
