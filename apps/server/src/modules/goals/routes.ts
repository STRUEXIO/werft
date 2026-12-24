import { Hono } from 'hono';
import { addMeasurementInput, createGoalInput, createRiskInput, measureInput, reviewRiskInput, updateGoalInput, updateRiskInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Objectives & Risks (ADR 0084) – Reading/writing rights and area are checked by the service */
export const goalRoutes = new Hono<AppEnv>();
const gctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.GoalsCtx;
const json = <T extends { body: unknown; status: 200 | 201 }>(c: { json: (b: unknown, s: 200 | 201) => Response }, r: T) => c.json(r.body, r.status);

goalRoutes.get('/projects/:pid/goals', async (c) => c.json(await service.register(await gctx(c))));
goalRoutes.post('/projects/:pid/goals', async (c) => json(c, await service.createGoal(await gctx(c), await parseJson(c, createGoalInput))));
goalRoutes.patch('/projects/:pid/goals/:id', async (c) => json(c, await service.updateGoal(await gctx(c), c.req.param('id'), await parseJson(c, updateGoalInput))));
goalRoutes.post('/projects/:pid/goals/:id/measurements', async (c) => json(c, await service.addMeasurement(await gctx(c), c.req.param('id'), await parseJson(c, addMeasurementInput))));
goalRoutes.post('/projects/:pid/goals/:id/measures', async (c) => json(c, await service.addMeasure(await gctx(c), 'goal', c.req.param('id'), await parseJson(c, measureInput))));
goalRoutes.post('/projects/:pid/risks', async (c) => json(c, await service.createRisk(await gctx(c), await parseJson(c, createRiskInput))));
goalRoutes.patch('/projects/:pid/risks/:id', async (c) => json(c, await service.updateRisk(await gctx(c), c.req.param('id'), await parseJson(c, updateRiskInput))));
goalRoutes.post('/projects/:pid/risks/:id/review', async (c) => json(c, await service.reviewRisk(await gctx(c), c.req.param('id'), await parseJson(c, reviewRiskInput))));
goalRoutes.post('/projects/:pid/risks/:id/measures', async (c) => json(c, await service.addMeasure(await gctx(c), 'risk', c.req.param('id'), await parseJson(c, measureInput))));
