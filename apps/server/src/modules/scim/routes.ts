import { Hono } from 'hono';
import { createScimTokenInput } from '@werft/contracts';
import { type AppEnv, requireUser } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import * as scim from './service.js';

/** ADR 0278: SCIM accesses of a workspace (workspace admins). The protocol itself is at /scim/v2 (see app.ts). */
export const scimRoutes = new Hono<AppEnv>();

scimRoutes.get('/workspaces/:wid/scim-tokens', async (c) => c.json({ items: await scim.listTokens(requireUser(c), c.req.param('wid')) }));
scimRoutes.post('/workspaces/:wid/scim-tokens', async (c) => {
  const r = await scim.createToken(requireUser(c), c.req.param('wid'), await parseJson(c, createScimTokenInput));
  return c.json(r.body, r.status);
});
scimRoutes.post('/workspaces/:wid/scim-tokens/:id/revoke', async (c) => c.json(await scim.revokeToken(requireUser(c), c.req.param('wid'), c.req.param('id'))));
