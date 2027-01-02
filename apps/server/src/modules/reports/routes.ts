import { reportOverloads } from '../capacity/service.js';
import { Hono } from 'hono';
import { createBaselineInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Basic plan and status report (ADR 0091) – View filters the service */
export const reportRoutes = new Hono<AppEnv>();
const rctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.ReportCtx;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

reportRoutes.get('/projects/:pid/report', async (c) => {
  const b = c.req.query('baseline');
  if (b && !uuid.test(b)) throw badRequest('Ungültiger Basisplan.');
  const ctx = await rctx(c);
  const report = await service.report(ctx, b);
  if (ctx.role === 'lead' && !report.guestView && !ctx.access.preview) {
    const capacity = await reportOverloads(ctx.actor, ctx.workspaceId, ctx.projectId);
    if (capacity) {
      report.capacityFrom = capacity.from;
      if (capacity.conflicts.length) report.capacityWarning = { workspaceId: ctx.workspaceId, conflicts: capacity.conflicts };
    }
  }
  return c.json(report);
});
reportRoutes.get('/projects/:pid/baselines', async (c) => c.json({ items: await service.listBaselines(await rctx(c)) }));
reportRoutes.post('/projects/:pid/baselines', async (c) => {
  const r = await service.createBaseline(await rctx(c), await parseJson(c, createBaselineInput));
  return c.json(r.body, r.status);
});
