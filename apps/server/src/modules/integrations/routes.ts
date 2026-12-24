import { Hono } from 'hono';
import { createApiTokenInput, createWebhookInput, googleAppInput, microsoftAppInput, updateWebhookInput, workspaceTeamsInput } from '@werft/contracts';
import * as microsoft from './microsoft.js';
import * as teamsWs from './teamsWorkspace.js';
import { type AppEnv, requireUser } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { opIdSchema } from '@werft/contracts';
import { z } from 'zod';
import { projectCtx } from '../tasks/routes.js';
import { db } from '../../platform/db/index.js';
import { projectIdOfWebhook } from './repository.js';
import * as tokens from './tokens.js';
import * as hooks from './webhooks.js';

/** Integrations (ADR 0095): own API accesses, webhooks of the project management – both never via an API access */
export const integrationRoutes = new Hono<AppEnv>();

integrationRoutes.get('/me/tokens', async (c) => c.json({ items: await tokens.listTokens(requireUser(c)) }));
integrationRoutes.post('/me/tokens', async (c) => {
  const r = await tokens.createToken(requireUser(c), await parseJson(c, createApiTokenInput));
  return c.json(r.body, r.status);
});
integrationRoutes.post('/me/tokens/:id/revoke', async (c) => c.json(await tokens.revokeToken(requireUser(c), c.req.param('id'))));

const hctx = async (c: Parameters<typeof projectCtx>[0], pid: string) => (await projectCtx(c, pid)) as hooks.HookCtx;
const byHook = async (c: Parameters<typeof projectCtx>[0]) => {
  requireUser(c);
  const pid = await projectIdOfWebhook(db, c.req.param('id') ?? '');
  if (!pid) throw notFound();
  return hctx(c, pid);
};

integrationRoutes.get('/projects/:pid/webhooks', async (c) => c.json({ items: await hooks.list(await hctx(c, c.req.param('pid'))) }));
integrationRoutes.post('/projects/:pid/webhooks', async (c) => {
  const r = await hooks.create(await hctx(c, c.req.param('pid')), await parseJson(c, createWebhookInput));
  return c.json(r.body, r.status);
});
integrationRoutes.patch('/webhooks/:id', async (c) => {
  const r = await hooks.update(await byHook(c), c.req.param('id'), await parseJson(c, updateWebhookInput));
  return c.json(r.body, r.status);
});
integrationRoutes.post('/webhooks/:id/remove', async (c) => {
  const { opId } = await parseJson(c, z.object({ opId: opIdSchema }));
  const r = await hooks.remove(await byHook(c), c.req.param('id'), opId);
  return c.json(r.body, r.status);
});
integrationRoutes.post('/webhooks/:id/test', async (c) => c.json(await hooks.ping(await byHook(c), c.req.param('id'))));

/* F10 (ADR 0290): Microsoft app registration (instance administration) */
integrationRoutes.get('/admin/integrations/microsoft', async (c) => c.json(await microsoft.appDto(requireUser(c), 'microsoft')));
integrationRoutes.put('/admin/integrations/microsoft', async (c) => c.json(await microsoft.setApp(requireUser(c), 'microsoft', await parseJson(c, microsoftAppInput))));
integrationRoutes.delete('/admin/integrations/microsoft', async (c) => c.json(await microsoft.removeApp(requireUser(c), 'microsoft', (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));
/* F10 (ADR 0292): Google OAuth client */
integrationRoutes.get('/admin/integrations/google', async (c) => c.json(await microsoft.appDto(requireUser(c), 'google')));
integrationRoutes.put('/admin/integrations/google', async (c) => c.json(await microsoft.setApp(requireUser(c), 'google', await parseJson(c, googleAppInput))));
integrationRoutes.delete('/admin/integrations/google', async (c) => c.json(await microsoft.removeApp(requireUser(c), 'google', (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));

/* F10 (ADR 0291): Teams channel for all projects of a workspace */
integrationRoutes.get('/workspaces/:ws/teams-channel', async (c) => c.json(await teamsWs.getTeams(requireUser(c), c.req.param('ws'))));
integrationRoutes.put('/workspaces/:ws/teams-channel', async (c) => c.json(await teamsWs.setTeams(requireUser(c), c.req.param('ws'), await parseJson(c, workspaceTeamsInput))));
