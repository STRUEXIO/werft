import { Hono } from 'hono';
import { z } from 'zod';
import { createBookingInput, createResourceInput, createSharedResourceInput, createShiftInput, opIdSchema, respondShiftInput, updateBookingInput, updateResourceInput, updateShiftInput } from '@werft/contracts';
import { type AppEnv, requireUser } from '../../app/context.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Resources & Assignments (ADR 0083) – Planning law and area is checked by the service */
export const resourceRoutes = new Hono<AppEnv>();
const rctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.ResourcesCtx;
const json = <T extends { body: unknown; status: 200 | 201 }>(c: { json: (b: unknown, s: 200 | 201) => Response }, r: T) => c.json(r.body, r.status);

resourceRoutes.get('/projects/:pid/resources', async (c) => c.json(await service.overview(await rctx(c), { from: c.req.query('from'), to: c.req.query('to') })));
resourceRoutes.post('/projects/:pid/resources', async (c) => json(c, await service.createResource(await rctx(c), await parseJson(c, createResourceInput))));
resourceRoutes.patch('/projects/:pid/resources/:id', async (c) => json(c, await service.updateResource(await rctx(c), c.req.param('id'), await parseJson(c, updateResourceInput))));
resourceRoutes.post('/projects/:pid/bookings', async (c) => json(c, await service.createBooking(await rctx(c), await parseJson(c, createBookingInput))));
resourceRoutes.patch('/projects/:pid/bookings/:id', async (c) => json(c, await service.updateBooking(await rctx(c), c.req.param('id'), await parseJson(c, updateBookingInput))));
resourceRoutes.post('/projects/:pid/shifts', async (c) => json(c, await service.createShift(await rctx(c), await parseJson(c, createShiftInput))));
resourceRoutes.patch('/projects/:pid/shifts/:id', async (c) => json(c, await service.updateShift(await rctx(c), c.req.param('id'), await parseJson(c, updateShiftInput))));
resourceRoutes.post('/projects/:pid/shifts/:id/respond', async (c) => json(c, await service.respondShift(await rctx(c), c.req.param('id'), await parseJson(c, respondShiftInput))));
resourceRoutes.delete('/projects/:pid/shifts/:id', async (c) => json(c, await service.removeShift(await rctx(c), c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));

/** ADR 0096: Resources of the workspace – administration only */
const admin = async (c: Parameters<typeof projectCtx>[0]) => {
  const user = requireUser(c);
  const wid = c.req.param('wid') ?? '';
  await requireWorkspace(user, wid, 'admin');
  return { user, wid };
};
resourceRoutes.get('/workspaces/:wid/resources', async (c) => {
  const { wid } = await admin(c);
  return c.json({ items: await service.listShared(wid) });
});
resourceRoutes.post('/workspaces/:wid/resources', async (c) => {
  const { user, wid } = await admin(c);
  return json(c, await service.createShared(user.id, wid, await parseJson(c, createSharedResourceInput)));
});
resourceRoutes.patch('/workspaces/:wid/resources/:id', async (c) => {
  const { user, wid } = await admin(c);
  return json(c, await service.updateShared(user.id, wid, c.req.param('id'), await parseJson(c, updateResourceInput)));
});
