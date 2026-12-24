import { Hono } from 'hono';
import { emergencyAccessInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import { getProject } from '../projects/repository.js';
import { requireWorkspace } from '../workspaces/policy.js';
import * as service from './service.js';

export const emergency = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

emergency.get('/workspaces/:wid/all-projects', async (c) => {
  const actor = requireUser(c);
  await requireWorkspace(actor, c.req.param('wid'), 'admin');
  return c.json({ items: await service.allProjects(c.req.param('wid'), actor.id) });
});

emergency.get('/workspaces/:wid/emergency-log', async (c) => {
  const actor = requireUser(c);
  await requireWorkspace(actor, c.req.param('wid'), 'admin');
  return c.json({ items: await service.log(c.req.param('wid')) });
});

emergency.post('/projects/:pid/emergency-access', async (c) => {
  const actor = requireUser(c);
  const pid = c.req.param('pid');
  const p = uuid.test(pid) ? await getProject(db, pid) : null;
  if (!p) throw notFound();
  // Those who are not members of the workspace will not learn (404); members without an admin role will get 403
  await requireWorkspace(actor, p.workspaceId, 'admin');
  const r = await service.enter(actor, p.workspaceId, pid, await parseJson(c, emergencyAccessInput));
  return c.json(r.body, r.status);
});
