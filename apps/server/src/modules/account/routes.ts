import { getInstance } from '../administration/repository.js';
import { availableFor, chatAvailableFor, commentsAvailableFor, talkAvailableFor } from '../ai/assistant.js';
import { lookupEnabled } from '../files/linkLookup.js';
import { confirmEmailChange } from '../administration/users.js';
import { maxUploadBytes } from '../../platform/files.js';
import { loginProviders } from '../identity/service.js';
import { isLinkGuestEmail } from '@werft/domain';
import { linkAccessOf } from '../projectlinks/service.js';
import { eq } from 'drizzle-orm';
import { getAppearance } from '../administration/repository.js';
import { Hono } from 'hono';
import { z } from 'zod';
import type { MeDto, PublicConfigDto } from '@werft/contracts';
import { opIdSchema, emailSchema, nameSchema } from '@werft/contracts';
import { slugify } from '@werft/domain';
import { config } from '../../app/config.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { jsonWithCookies } from '../../app/http.js';
import { parseJson, unprocessable } from '../../app/errors.js';
import { auth, passkeysAvailable } from '../../platform/auth.js';
import { db, schema } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { mailEnabled } from '../../platform/mail.js';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { needsSetup, runSetup } from '../../platform/setup.js';
import { workspacesOfUser } from '../workspaces/repository.js';

export const accountPublic = new Hono<AppEnv>();
export const account = new Hono<AppEnv>();

accountPublic.get('/config', async (c) => {
  const brand = await getAppearance(db, 'instance', null);
  const body: PublicConfigDto = {
    logo: brand?.branding.logo ?? null, logoDark: brand?.branding.logoDark ?? null, favicon: brand?.branding.favicon ?? null, color: brand?.branding.color ?? null,
    instanceName: config.instanceName,
    maxUploadBytes: maxUploadBytes(),
    version: config.version,
    needsSetup: await needsSetup(),
    mailEnabled: mailEnabled(),
    passkeys: passkeysAvailable,
    loginProviders: await loginProviders(),
  };
  return c.json(body);
});

const setupInput = z.object({
  key: z.string().min(1).max(200),
  name: nameSchema,
  email: emailSchema,
  password: z.string().min(10).max(200),
  workspaceName: nameSchema,
});

/**
 * Initial setup: first instance admin and first workspace in one step, then the path is closed.
 */
accountPublic.post('/setup', async (c) => {
  await hit(`setup:${clientIp(c)}`, 10, 60_000);
  const input = await parseJson(c, setupInput);
  const res = await runSetup(input.key, input.email, () =>
    auth.api.signUpEmail({ body: { name: input.name, email: input.email, password: input.password }, headers: c.req.raw.headers, asResponse: true }),
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw unprocessable(err?.message ?? 'Das Konto konnte nicht angelegt werden.');
  }
  const created = (await res.json()) as { user: { id: string } };
  const ws = await db.transaction(async (tx) => {
    const [w] = await tx.insert(schema.workspace).values({ name: input.workspaceName, slug: slugify(input.workspaceName), createdBy: created.user.id }).returning();
    await tx.insert(schema.workspaceMember).values({ workspaceId: w!.id, userId: created.user.id, role: 'admin' });
    await emitEvent(tx, { scope: { type: 'workspace', id: w!.id }, workspaceId: w!.id, type: 'workspace.updated', actorId: created.user.id, entityId: w!.id, payload: { name: w!.name, version: w!.version } });
    return w!;
  });
  return jsonWithCookies({ workspaceId: ws.id }, 201, res);
});

account.get('/me', async (c) => {
  const user = requireUser(c);
  const [row] = await db.select().from(schema.user).where(eq(schema.user.id, user.id));
  const body: MeDto = {
    user: { id: user.id, name: row!.name, email: user.email, isInstanceAdmin: row!.isInstanceAdmin, adminScopes: row!.isInstanceAdmin ? [] : ((row!.adminScopes ?? []) as ('users' | 'audit' | 'workspaces')[]), image: row!.image, updatedAt: row!.updatedAt.toISOString(), language: row!.language ?? null },
    workspaces: await workspacesOfUser(db, user.id),
    ...(isLinkGuestEmail(user.email) ? { linkAccess: await linkAccessOf(user.id) } : {}),
    ...((await lookupEnabled()) ? { linkLookup: true } : {}),
    ...((await getInstance())?.detailDefault === 'full' ? { detailDefault: 'full' as const } : {}),
    ...((await availableFor(user)) ? { assistant: true } : {}),
    ...((await chatAvailableFor(user)) ? { assistantChat: true } : {}),
    ...((await commentsAvailableFor(user)) ? { assistantComments: true } : {}),
    ...(config.agents ? { agents: true } : {}),
    ...((await talkAvailableFor(user)) ? { assistantTalk: true } : {}),
    display: await (async () => {
      const [d] = await db.select().from(schema.userDisplay).where(eq(schema.userDisplay.userId, user.id));
      return d ? { theme: d.theme, density: d.density, motion: d.motion, toolbar: d.toolbar, insights: d.insights, insightsHidden: d.insightsHidden, style: d.style, ...(d.width === 'full' ? { width: 'full' as const } : {}), ...(Object.keys(d.details ?? {}).length ? { details: d.details } : {}) } : null;
    })(),
  };
  return c.json(body);
});

accountPublic.post('/account/confirm-email', async c => {
  await hit('email-confirm:' + clientIp(c), 20, 60000);
  const input = await parseJson(c, z.object({ token: z.string().min(32).max(100), opId: opIdSchema }));
  const r = await confirmEmailChange(input.token, input.opId); return c.json(r.body, r.status);
});
