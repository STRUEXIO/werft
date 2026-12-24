import { Hono } from 'hono';
import { instancePoliciesInput, workspacePoliciesInput } from '@werft/contracts';
import { type AppEnv, requireUser } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import * as policies from './service.js';

/** F7, ADR 0282: console and policies */
export const policyRoutes = new Hono<AppEnv>();

policyRoutes.get('/admin/workspace-overview', async (c) => c.json({ items: await policies.overview(requireUser(c)) }));
policyRoutes.get('/admin/policies', async (c) => c.json(await policies.instanceDto(requireUser(c))));
policyRoutes.put('/admin/policies', async (c) => {
  const r = await policies.saveInstance(requireUser(c), await parseJson(c, instancePoliciesInput));
  return c.json(r.body, r.status);
});
policyRoutes.get('/workspaces/:wid/policies', async (c) => c.json(await policies.workspaceDto(requireUser(c), c.req.param('wid'))));
policyRoutes.put('/workspaces/:wid/policies', async (c) => {
  const r = await policies.saveWorkspace(requireUser(c), c.req.param('wid'), await parseJson(c, workspacePoliciesInput));
  return c.json(r.body, r.status);
});
