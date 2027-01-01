import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { createRuleInput, opIdSchema, previewRuleInput, runRuleInput, updateRuleInput } from '@werft/contracts';
import { eq } from 'drizzle-orm';
import { type AppEnv } from '../../app/context.js';
import { forbidden, notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Automations (G02, ADR 0066): management by project management; buttons for everyone with "edit" */
export const automationRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function leadCtx(c: Context<AppEnv>, projectId: string) {
  const ctx = await projectCtx(c, projectId);
  if (ctx.role !== 'lead') throw forbidden('Regeln verwaltet die Projektleitung.');
  return ctx;
}

async function byRule(c: Context<AppEnv>, lead = true) {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [r] = await db.select({ projectId: schema.automationRule.projectId }).from(schema.automationRule).where(eq(schema.automationRule.id, id));
  if (!r) throw notFound();
  return { ctx: lead ? await leadCtx(c, r.projectId) : await projectCtx(c, r.projectId), id };
}

automationRoutes.get('/projects/:pid/automations', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  return c.json({ items: await service.listRules(ctx.projectId) });
});

automationRoutes.post('/projects/:pid/automations', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  const r = await service.createRule(ctx, await parseJson(c, createRuleInput));
  return c.json(r.body, r.status);
});

automationRoutes.post('/projects/:pid/automations/preview', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  return c.json(await service.previewRule(ctx, await parseJson(c, previewRuleInput)));
});

automationRoutes.get('/projects/:pid/automations/manual', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await service.manualRules(ctx) });
});

automationRoutes.patch('/automations/:id', async (c) => {
  const { ctx, id } = await byRule(c);
  const r = await service.updateRule(ctx, id, await parseJson(c, updateRuleInput));
  return c.json(r.body, r.status);
});

automationRoutes.delete('/automations/:id', async (c) => {
  const { ctx, id } = await byRule(c);
  const r = await service.removeRule(ctx, id, (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});

automationRoutes.get('/automations/:id/runs', async (c) => {
  const { id } = await byRule(c);
  return c.json({ items: await service.runs(id) });
});

automationRoutes.post('/automations/:id/run', async (c) => {
  const { ctx, id } = await byRule(c, false);
  return c.json(await service.runManual(ctx, id, await parseJson(c, runRuleInput)));
});

automationRoutes.post('/automation-runs/:id/retry', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [run] = await db.select({ projectId: schema.automationRun.projectId }).from(schema.automationRun).where(eq(schema.automationRun.id, id));
  if (!run) throw notFound();
  const ctx = await leadCtx(c, run.projectId);
  return c.json(await service.retry(ctx, id));
});

automationRoutes.post('/automation-runs/:id/reassign', async c => {
  const runId = c.req.param('id');
  if (!uuid.test(runId)) throw notFound();
  const [run] = await db.select().from(schema.automationRun).where(eq(schema.automationRun.id, runId));
  if (!run?.targetId || run.targetKind !== 'task') throw notFound();
  const ctx = await leadCtx(c, run.projectId);
  const input = await parseJson(c, z.object({ opId: opIdSchema, userId: z.string().min(1).max(100), expectedVersion: z.number().int().positive() }));
  const { changeAssignees } = await import('../tasks/service.js');
  const r = await changeAssignees(ctx, run.targetId, { opId: input.opId, add: [input.userId], remove: [] }, { runId, expectedVersion: input.expectedVersion });
  return c.json(r.body, r.status);
});
