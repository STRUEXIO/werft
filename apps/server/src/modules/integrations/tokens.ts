import { instancePolicies, requireInstancePolicy } from '../policies/rules.js';
import { audit } from '../../platform/audit.js';
import { and, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { ApiTokenCreatedDto, ApiTokenDto } from '@werft/contracts';
import { isLinkGuestEmail } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { forbidden, idTaken, notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { hit } from '../../platform/ratelimit.js';

/**
 * Persönliche API-Zugänge (G12, ADR 0095). Ein Zugang handelt als die Person – jede Route prüft wie bei einer
 * Sitzung. Zusätzlich: nur lesend (GET) oder lesend und schreibend, nie Konto/Zugänge/Webhooks/Verwaltung/Notfall,
 * nie Instanz-Administration, begrenzte Anfragen je Minute. Gespeichert wird nur die Prüfsumme.
 */
const { apiToken, user, workspaceMember } = schema;
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
export const TOKEN_PREFIX = 'werft_';

function dto(r: typeof apiToken.$inferSelect): ApiTokenDto {
  return {
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scope: r.scope,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
  };
}

/** Nur Personen mit echter (Nicht-Gast-)Mitgliedschaft – Gäste und Linkgäste bekommen keine API-Zugänge */
async function requireEligible(actor: SessionUser) {
  if (isLinkGuestEmail(actor.email)) throw forbidden('Über einen Projektlink gibt es keine API-Zugänge.');
  const [m] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.userId, actor.id), sql`${workspaceMember.role} <> 'guest'`, eq(workspaceMember.suspended, false)));
  if (!m?.n) throw forbidden('API-Zugänge gibt es nur für Mitglieder einer Arbeitsgruppe.');
}

export async function listTokens(actor: SessionUser): Promise<ApiTokenDto[]> {
  const rows = await db.select().from(apiToken).where(eq(apiToken.userId, actor.id)).orderBy(desc(apiToken.createdAt));
  return rows.map(dto);
}

export async function createToken(actor: SessionUser, input: { opId: string; id: string; name: string; scope: 'read' | 'write'; expiresInDays: number | null }) {
  await requireEligible(actor);
  requireInstancePolicy('apiTokens');
  const { opId, ...request } = input;
  // Das Geheimnis steht nur in der ersten Antwort; die gespeicherte Antwort (Wiederholung) enthält es nicht
  return runOperation<ApiTokenCreatedDto>(
    { scope: `user:${actor.id}`, actorId: actor.id, opId, kind: 'api-token.create', request },
    201,
    async (tx) => {
      const [dup] = await tx.select({ id: apiToken.id }).from(apiToken).where(eq(apiToken.id, input.id));
      if (dup) throw idTaken();
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(apiToken).where(and(eq(apiToken.userId, actor.id), isNull(apiToken.revokedAt)))) as [{ n: number }];
      if (n >= 20) throw forbidden('Höchstens 20 aktive API-Zugänge – bitte nicht mehr benötigte widerrufen.');
      const secret = TOKEN_PREFIX + randomBytes(32).toString('base64url');
      const [row] = await tx
        .insert(apiToken)
        .values({
          id: input.id,
          userId: actor.id,
          name: input.name,
          prefix: secret.slice(0, 12),
          hash: hash(secret),
          scope: input.scope,
          expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
        })
        .returning();
      return { token: dto(row!), secret };
    },
    (b) => ({ ...b, secret: null }),
  );
}

export async function revokeToken(actor: SessionUser, id: string): Promise<ApiTokenDto> {
  const [row] = await db
    .update(apiToken)
    .set({ revokedAt: sql`coalesce(${apiToken.revokedAt}, now())` })
    .where(and(eq(apiToken.id, id), eq(apiToken.userId, actor.id)))
    .returning();
  if (!row) throw notFound();
  await audit(db, { action: 'api-token.revoke', actorId: actor.id, target: row.id, detail: { name: row.name } });
  return dto(row);
}

/** Anmeldung über `Authorization: Bearer werft_…`; null = ungültig, abgelaufen oder widerrufen */
export async function tokenUser(secret: string): Promise<{ user: SessionUser; token: { id: string; scope: 'read' | 'write' } } | null> {
  if (!secret.startsWith(TOKEN_PREFIX) || secret.length > 100) return null;
  const [r] = await db
    .select({ t: apiToken, name: user.name, email: user.email, language: user.language })
    .from(apiToken)
    .innerJoin(user, eq(user.id, apiToken.userId))
    .where(and(eq(apiToken.hash, hash(secret)), isNull(apiToken.revokedAt), or(isNull(apiToken.expiresAt), gt(apiToken.expiresAt, new Date()))));
  if (!r || isLinkGuestEmail(r.email)) return null;
  // ADR 0282: switched off for the instance = no API access works
  if (instancePolicies().apiTokens === false) return null;
  await hit(`api-token:${r.t.id}`, 600, 60_000);
  // „zuletzt benutzt“ höchstens einmal je Minute schreiben
  void db
    .update(apiToken)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(apiToken.id, r.t.id), or(isNull(apiToken.lastUsedAt), lt(apiToken.lastUsedAt, new Date(Date.now() - 60_000)))))
    .catch(() => {});
  // Instanz-Administration nie über einen API-Zugang
  return { user: { id: r.t.userId, name: r.name, email: r.email, isInstanceAdmin: false, language: r.language ?? null }, token: { id: r.t.id, scope: r.t.scope } };
}

/** Wege, die über einen API-Zugang nie erreichbar sind (Konto, Zugänge, Webhooks, Verwaltung, Notfall, Externes) */
const BLOCKED = [
  /^\/api\/account(\/|$)/,
  /^\/api\/messenger(\/|$)/,
  // ADR 0375: the assistant lives in the chat and its history spans all workspaces – like the messenger, browser only
  /^\/api\/assistant(\/|$)/,
  /^\/api\/auth\//,
  /^\/api\/admin(\/|$)/,
  /^\/api\/setup(\/|$)/,
  /^\/api\/me\/(tokens|caldav|profile|push|drives)/,
  // ADR 0363: external storage acts with personal accounts at other services – only in the browser
  /^\/api\/projects\/[^/]+\/drives(\/|$)/,
  /^\/api\/projects\/[^/]+\/files\/external(\/|$)/,
  /^\/api\/files\/[^/]+\/remote(\/|$)/,
  /^\/api\/webhooks(\/|$)/,
  /^\/api\/projects\/[^/]+\/(webhooks|external-lock|emergency-access|pending-members)(\/|$)/,
  /^\/api\/workspaces\/[^/]+\/emergency-log/,
  /^\/api\/workspaces\/[^/]+\/scim-tokens/,
  /^\/api\/workspaces\/[^/]+\/audit/,
  /^\/api\/workspaces\/[^/]+\/policies/,
  /^\/api\/external-access/,
  /^\/api\/invitations\//,
];
export function tokenBlocked(method: string, path: string, scope: 'read' | 'write'): string | null {
  if (BLOCKED.some((r) => r.test(path))) return 'Dieser Weg ist über einen API-Zugang nicht erreichbar.';
  if (scope === 'read' && method !== 'GET' && method !== 'HEAD') return 'Dieser API-Zugang darf nur lesen.';
  return null;
}
