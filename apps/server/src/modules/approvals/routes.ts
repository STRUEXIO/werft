import { Hono } from 'hono';
import { z } from 'zod';
import { APPROVAL_KINDS, decideApprovalInput, opIdSchema, REGISTER_FILTERS, requestApprovalInput, startRunInput, substituteInput, type ApprovalKind, type RegisterFilter } from '@werft/contracts';
import { db } from '../../platform/db/index.js';
import { areaScope } from '../areas/service.js';
import { type AppEnv } from '../../app/context.js';
import { badRequest, forbidden, notFound, parseJson } from '../../app/errors.js';
import { flushPage } from '../docs/rooms.js';
import { projectCtx } from '../tasks/routes.js';
import * as runs from './runs.js';
import * as service from './service.js';

/** Approval (audit 0.36 stage C, ADR 0035) */
export const approvalRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** W4 (ADR 0071): Release Register – approvals and decisions of the project, only visible */
approvalRoutes.get('/projects/:pid/register', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const filter = (REGISTER_FILTERS as readonly string[]).includes(c.req.query('filter') ?? '') ? (c.req.query('filter') as RegisterFilter) : 'open';
  const scope = await areaScope(db, ctx.projectId, c.req.query('area'));
  return c.json(await service.register(ctx.projectId, ctx.actor.id, filter, ctx.access, scope));
});

/** Approvals of content (`kind`, `id`) */
approvalRoutes.get('/projects/:pid/approvals', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const kind = c.req.query('kind') as ApprovalKind;
  const id = c.req.query('id') ?? '';
  if (!(APPROVAL_KINDS as readonly string[]).includes(kind) || !uuid.test(id)) throw badRequest('Bitte Art und ID angeben.');
  const items = await service.forTarget(ctx.projectId, { kind, id }, ctx.access);
  if (!items) throw notFound();
  if (ctx.role !== 'guest' && !items.some(a => a.runId) && await runs.hasProcedure(ctx.projectId, kind, id))
    return c.json({ items, hasRun: true });
  return c.json({ items });
});

approvalRoutes.post('/projects/:pid/approvals', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  // Guests accept but do not ask (Guests' list only contains "deciding")
  if (ctx.role === 'guest') throw forbidden();
  const input = await parseJson(c, requestApprovalInput);
  if (input.kind === 'page') await flushPage(input.targetId);
  const r = await service.requestApproval(ctx, input);
  return c.json(r.body, r.status);
});

/** About the ID of approval: identifying the project, checking membership (foreign = 404) */
async function byId(c: Parameters<typeof projectCtx>[0]) {
  const id = c.req.param('id') ?? '';
  const pid = uuid.test(id) ? await service.projectIdOf(id) : null;
  if (!pid) throw notFound();
  return { ctx: await projectCtx(c, pid), id };
}

approvalRoutes.get('/approvals/:id', async (c) => {
  const { ctx, id } = await byId(c);
  const ref = await service.reference(db, ctx.projectId, id, ctx.access);
  if (!ref) throw notFound();
  return c.json((await service.toDtos(db, [ref.row]))[0]);
});

approvalRoutes.post('/approvals/:id/decide', async (c) => {
  const { ctx, id } = await byId(c);
  const r = await service.decide(ctx, id, await parseJson(c, decideApprovalInput));
  return c.json(r.body, r.status);
});

approvalRoutes.post('/approvals/:id/withdraw', async (c) => {
  const { ctx, id } = await byId(c);
  if (ctx.role === 'guest') throw forbidden();
  const r = await service.withdraw(ctx, id, (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});

/* ---------- approval procedure (G10), ADR 0086 ---------- */

approvalRoutes.get('/projects/:pid/approval-runs', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const kind = c.req.query('kind') as ApprovalKind;
  const id = c.req.query('id') ?? '';
  if (!(APPROVAL_KINDS as readonly string[]).includes(kind) || !uuid.test(id)) throw badRequest('Bitte Art und ID angeben.');
  const items = await runs.runsFor(ctx.projectId, { kind, id }, ctx.access);
  if (!items) throw notFound();
  return c.json({ items });
});
approvalRoutes.post('/projects/:pid/approval-runs', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role === 'guest') throw forbidden();
  const input = await parseJson(c, startRunInput);
  if (input.kind === 'page') await flushPage(input.targetId);
  const r = await runs.startRun(ctx, input);
  return c.json(r.body, r.status);
});
approvalRoutes.post('/projects/:pid/approval-runs/:id/withdraw', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role === 'guest') throw forbidden();
  const r = await runs.withdrawRun(ctx, c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});
approvalRoutes.post('/projects/:pid/approval-runs/:id/substitute', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role === 'guest') throw forbidden();
  const r = await runs.substitute(ctx, c.req.param('id'), await parseJson(c, substituteInput));
  return c.json(r.body, r.status);
});
