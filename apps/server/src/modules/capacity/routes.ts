import { Hono } from 'hono';
import { z } from 'zod';
import { capacityTaskInput, capacityForecastInput, capacityActionInput, demandInput, uuidSchema, absenceInput, capacitySwitchInput, opIdSchema, taskEffortInput, timeViewerInput, workPatternInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { projectCtx, taskCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** F11 (ADR 0289): capacity planning */
export const capacityRoutes = new Hono<AppEnv>();
const json = <T extends { body: unknown; status: 200 | 201 }>(c: { json: (b: unknown, s: 200 | 201) => Response }, r: T) => c.json(r.body, r.status);

capacityRoutes.get('/tasks/:tid/effort', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json(await service.getEffort(ctx, taskId));
});
capacityRoutes.put('/tasks/:tid/effort', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return json(c, await service.setEffort(ctx, taskId, await parseJson(c, taskEffortInput)));
});

capacityRoutes.get('/me/availability', async (c) => c.json(await service.myAvailability(requireUser(c))));
capacityRoutes.put('/me/work-pattern', async (c) => json(c, await service.setWorkPattern(requireUser(c), await parseJson(c, workPatternInput))));
capacityRoutes.post('/me/absences', async (c) => json(c, await service.addAbsence(requireUser(c), await parseJson(c, absenceInput))));
capacityRoutes.delete('/me/absences/:id', async (c) => json(c, await service.removeAbsence(requireUser(c), c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));

capacityRoutes.get('/workspaces/:ws/capacity', async (c) => c.json(await service.overview(requireUser(c), c.req.param('ws'), { from: c.req.query('from'), to: c.req.query('to'), team: c.req.query('team'), led: c.req.query('led') })));
capacityRoutes.put('/workspaces/:ws/capacity', async (c) => json(c, await service.setEnabled(requireUser(c), c.req.param('ws'), await parseJson(c, capacitySwitchInput))));
capacityRoutes.get('/workspaces/:ws/capacity-viewers', async (c) => c.json({ items: await service.viewers(requireUser(c), c.req.param('ws')) }));
capacityRoutes.put('/workspaces/:ws/capacity-viewers/:uid', async (c) => json(c, await service.setViewer(requireUser(c), c.req.param('ws'), c.req.param('uid'), true, (await parseJson(c, timeViewerInput)).opId)));
capacityRoutes.delete('/workspaces/:ws/capacity-viewers/:uid', async (c) => json(c, await service.setViewer(requireUser(c), c.req.param('ws'), c.req.param('uid'), false, (await parseJson(c, timeViewerInput)).opId)));

capacityRoutes.get('/workspaces/:ws/capacity/drafts', async c =>
  c.json(await service.demandPlans(requireUser(c), c.req.param('ws'))));
capacityRoutes.post('/workspaces/:ws/capacity/drafts', async c =>
  json(c, await service.changeDemand(requireUser(c), c.req.param('ws'), await parseJson(c, demandInput))));
capacityRoutes.delete('/workspaces/:ws/capacity/drafts/:id', async c => {
  const { opId } = await parseJson(c, z.object({ opId: opIdSchema }));
  return json(c, await service.changeDemand(requireUser(c), c.req.param('ws'), { opId, id: uuidSchema.parse(c.req.param('id')) }));
});

capacityRoutes.get('/workspaces/:ws/capacity/requests/:team', async c => {
  const team = uuidSchema.safeParse(c.req.param('team'));
  if (!team.success) return c.notFound();
  return c.json(await service.teamRequests(requireUser(c), c.req.param('ws'), team.data));
});
capacityRoutes.post('/workspaces/:ws/capacity/requests', async c =>
  json(c, await service.actOnDemand(requireUser(c), c.req.param('ws'), await parseJson(c, capacityActionInput))));

capacityRoutes.post('/workspaces/:ws/capacity/forecast', async c => {
  c.header('Cache-Control', 'private, no-store');
  return c.json(await service.demandForecast(requireUser(c), c.req.param('ws'), await parseJson(c, capacityForecastInput)));
});

capacityRoutes.post('/projects/:pid/capacity/tasks', async c =>
  json(c, await service.convertDemand(await projectCtx(c, c.req.param('pid')), await parseJson(c, capacityTaskInput))));
