import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveClientIp } from './clientip.js';

/**
 * Anfrage-Kontext (P15): Methode und Pfad der laufenden HTTP-Anfrage, damit die Rechteprüfung für Gäste
 * (`requireProject`) Schreibwege gegen eine feste Liste prüfen kann – ohne dass jede Route daran denken muss.
 */
export interface RequestInfo {
  method: string;
  path: string;
  /** P21: „Als Gast ansehen“ – User-ID des Gastes (nur für die Projektleitung, nur lesen) */
  viewAs?: string | null;
  /** ADR 0244: language of the request (generated texts such as exports, note templates, default names) */
  lang?: 'en' | 'de';
  /** ADR 0281: channel and client address for the audit log */
  via?: 'web' | 'api' | 'mcp' | 'caldav' | 'scim' | 'saml' | 'system';
  /** ADR 0370: a CalDAV access reaches exactly one workspace – everything else does not exist for it (404) */
  workspaceScope?: string;
  /** ADR 0374: … and only the projects chosen for it */
  projectScope?: readonly string[];
  /** ADR 0374: what „Mein Tag“ shows through this access (same rule as the calendar collection) */
  myDayScope?: 'off' | 'selected' | 'all';
  ip?: string | null;
}

/** ADR 0281/0285: client address – proxy headers only when the direct peer is a trusted proxy (clientip.ts) */
export function clientIp(headers: Headers, socket?: string | null): string | null {
  const ip = resolveClientIp(headers, socket);
  return ip ? ip.slice(0, 64) : null;
}

export const requestContext = new AsyncLocalStorage<RequestInfo>();
export const currentRequest = () => requestContext.getStore() ?? null;
