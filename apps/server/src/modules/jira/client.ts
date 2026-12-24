/*
 * F10 (ADR 0293): Jira REST client – one connection per instance, kept by the instance administration. Cloud
 * (*.atlassian.net) uses API v3 with e-mail + API token; Data Center/Server uses API v2 with a personal access token.
 * Only reads. The instance administration may point it at an internal Jira (no egress restriction for this admin-set
 * address); https only (http only with WERFT_WEBHOOK_ALLOW_PRIVATE for tests and development).
 */
import { config } from '../../app/config.js';
import { AppError } from '../../app/errors.js';
import { unseal } from '../administration/vault.js';

export interface JiraConn {
  baseUrl: string;
  auth: 'basic' | 'bearer';
  email: string | null;
  token: string;
}
let conn: JiraConn | null = null;
export const setJira = (c: JiraConn | null) => {
  conn = c;
};
export const jiraConn = () => conn;
export function applyJira(saved: { baseUrl: string; auth: 'basic' | 'bearer'; email: string | null; tokenSealed: string } | null | undefined) {
  if (!saved) return setJira(null);
  try {
    setJira({ baseUrl: saved.baseUrl, auth: saved.auth, email: saved.email, token: unseal<string>(saved.tokenSealed) });
  } catch {
    setJira(null);
  }
}

export const isCloud = (baseUrl: string) => /\.atlassian\.net$/i.test(new URL(baseUrl).hostname);
export const normalizeBase = (raw: string) => {
  const u = new URL(raw.trim());
  if (u.username || u.password) throw new AppError(400, 'bad_request', 'Zugangsdaten gehören nicht in die Adresse.');
  if (u.protocol !== 'https:' && !(config.webhookAllowPrivate && u.protocol === 'http:')) throw new AppError(400, 'bad_request', 'Bitte eine https-Adresse angeben.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
};

export class JiraError extends AppError {
  constructor(status: 404 | 409 | 502, message: string) {
    super(status, 'jira', message);
  }
}

export async function jiraGet<T>(path: string, c: JiraConn | null = conn, timeoutMs = 15_000): Promise<T> {
  if (!c) throw new JiraError(409, 'Jira ist nicht angebunden.');
  const api = isCloud(c.baseUrl) ? '/rest/api/3' : '/rest/api/2';
  const auth = c.auth === 'basic' ? `Basic ${Buffer.from(`${c.email ?? ''}:${c.token}`).toString('base64')}` : `Bearer ${c.token}`;
  let res: Response;
  try {
    res = await fetch(`${c.baseUrl}${api}${path}`, { headers: { authorization: auth, accept: 'application/json', 'user-agent': `Werft/${config.version}` }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new JiraError(502, 'Jira ist nicht erreichbar.');
  }
  if (res.status === 401 || res.status === 403) throw new JiraError(502, 'Jira lehnt den Zugang ab – bitte Zugangsdaten in der Verwaltung prüfen.');
  if (res.status === 404) throw new JiraError(404, 'In Jira nicht gefunden (oder keine Berechtigung).');
  if (!res.ok) throw new JiraError(502, `Jira antwortet mit Fehler ${res.status}.`);
  const text = await res.text();
  if (text.length > 20 * 1024 * 1024) throw new JiraError(502, 'Antwort von Jira zu groß.');
  return JSON.parse(text) as T;
}

export interface JiraIssue {
  key: string;
  fields: {
    summary?: string;
    description?: unknown;
    status?: { name?: string; statusCategory?: { key?: string } };
    assignee?: { accountId?: string; name?: string; key?: string; displayName?: string; emailAddress?: string } | null;
    duedate?: string | null;
    priority?: { name?: string } | null;
    labels?: string[];
  };
}
export const category = (i: JiraIssue): 'new' | 'indeterminate' | 'done' => {
  const k = i.fields.status?.statusCategory?.key;
  return k === 'done' ? 'done' : k === 'indeterminate' ? 'indeterminate' : 'new';
};
export const browseUrl = (key: string, c: JiraConn | null = conn) => (c ? `${c.baseUrl}/browse/${encodeURIComponent(key)}` : '');

/** Atlassian Document Format (Cloud) or wiki text (Server) → plain text */
export function plainDescription(d: unknown): string {
  if (typeof d === 'string') return d.slice(0, 20_000);
  const out: string[] = [];
  const walk = (n: unknown, line: string[]) => {
    if (!n || typeof n !== 'object') return;
    const node = n as { type?: string; text?: string; content?: unknown[]; attrs?: { url?: string } };
    if (node.type === 'text' && node.text) line.push(node.text);
    else if (node.type === 'hardBreak') line.push('\n');
    else if (node.type === 'mention' || node.type === 'emoji') line.push(String((node.attrs as { text?: string })?.text ?? ''));
    for (const c of node.content ?? []) walk(c, line);
  };
  const blocks = (d as { content?: unknown[] })?.content ?? [];
  for (const b of blocks) {
    const line: string[] = [];
    walk(b, line);
    const type = (b as { type?: string }).type;
    const text = line.join('');
    if (text.trim()) out.push(type === 'bulletList' || type === 'orderedList' ? text.split('\n').map((l) => `• ${l}`).join('\n') : text);
  }
  return out.join('\n\n').slice(0, 20_000);
}

/** "WEB-12", "web-12" or a browse/issue URL → key */
export function parseKey(raw: string): string | null {
  const s = raw.trim();
  const m = s.match(/(?:^|\/browse\/|selectedIssue=)([A-Za-z][A-Za-z0-9_]{0,19}-\d{1,9})(?:$|[/?#&])/) ?? s.match(/^([A-Za-z][A-Za-z0-9_]{0,19}-\d{1,9})$/);
  return m ? m[1]!.toUpperCase() : null;
}
