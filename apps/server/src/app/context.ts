import { eq } from 'drizzle-orm';
import { db, schema } from '../platform/db/index.js';
import type { Context, MiddlewareHandler } from 'hono';
import { auth } from '../platform/auth.js';
import { AppError, unauthorized } from './errors.js';
import { tokenBlocked, tokenUser } from '../modules/integrations/tokens.js';
import { CALDAV_PREFIX, caldavBlocked, caldavUser } from '../modules/caldav/access.js';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  isInstanceAdmin: boolean;
  /** F7, ADR 0282: delegated parts of the administration (never through API access) */
  adminScopes?: string[];
  /** ADR 0244: personal language; null/absent = browser (web) or instance default */
  language?: 'en' | 'de' | null;
}

export type AppEnv = {
  Variables: {
    user: SessionUser | null;
    /** ADR 0095: Anmeldung über einen API-Zugang; ADR 0370: oder einen CalDAV-Zugang (nur Aufgabenwege, eine Arbeitsgruppe) */
    token: { id: string; scope: 'read' | 'write'; kind?: 'caldav'; workspaceId?: string; projectIds?: string[]; myDay?: 'off' | 'selected' | 'all' } | null;
  };
};

/** Lädt die Sitzung einmal je Anfrage */
export const sessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  // ADR 0095: API-Zugang statt Sitzung – ungültig ist ungültig (kein Rückfall auf Cookies)
  const bearer = c.req.header('authorization');
  if (bearer && /^Bearer\s+/i.test(bearer)) {
    const secret = bearer.replace(/^Bearer\s+/i, '').trim();
    // ADR 0370: CalDAV-Passwort – nur die Aufgabenwege (Erlaubnisliste), nur die eigene Arbeitsgruppe
    if (secret.startsWith(CALDAV_PREFIX)) {
      const w = await caldavUser(secret);
      if (!w) throw unauthorized();
      const blocked = caldavBlocked(c.req.method, c.req.path, w.token.scope);
      if (blocked) throw new AppError(403, 'forbidden', blocked);
      c.set('user', w.user);
      c.set('token', { ...w.token, projectIds: w.projectIds, myDay: w.access.settings.myDay });
      return next();
    }
    const t = await tokenUser(secret);
    if (!t) throw unauthorized();
    const blocked = tokenBlocked(c.req.method, c.req.path, t.token.scope);
    if (blocked) throw new AppError(403, 'forbidden', blocked);
    c.set('user', t.user);
    c.set('token', t.token);
    return next();
  }
  c.set('token', null);
  const s = await auth.api.getSession({ headers: c.req.raw.headers });
  const [fresh] = s ? await db.select({ name: schema.user.name, isInstanceAdmin: schema.user.isInstanceAdmin, adminScopes: schema.user.adminScopes, language: schema.user.language }).from(schema.user).where(eq(schema.user.id, s.user.id)) : [];
  c.set(
    'user',
    s && fresh
      ? {
          id: s.user.id,
          name: fresh.name,
          email: s.user.email,
          isInstanceAdmin: fresh.isInstanceAdmin,
          adminScopes: fresh.adminScopes ?? [],
          language: fresh.language ?? null,
        }
      : null,
  );
  await next();
};

export function requireUser(c: Context<AppEnv>): SessionUser {
  const u = c.get('user');
  if (!u) throw unauthorized();
  return u;
}
