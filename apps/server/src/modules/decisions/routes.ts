import { Hono, type Context } from 'hono';
import { createDecisionInput, decideRequestInput, decisionTaskInput, openDecisionInput, updateDecisionInput, withdrawDecisionInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { forbidden, parseJson } from '../../app/errors.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/**
 * Entscheidungsanfragen (ADR 0077). Lesen nach Bereich (Entwürfe nur die anlegende Person); anfragen, ändern und
 * zurückziehen Leitung und Mitglieder; entscheiden nur die verantwortliche Person (auch ein namentlicher Gast).
 */
export const decisionRoutes = new Hono<AppEnv>();

function writer<T extends { role: string }>(ctx: T): T {
  if (ctx.role === 'guest') throw forbidden('Entscheidungen anfragen Projektleitung und Mitglieder.');
  return ctx;
}
const decisionCtx = async (c: Context<AppEnv>) => (await entityCtx(c, 'decision', c.req.param('id') ?? '')) as service.DecisionCtx;

decisionRoutes.get('/projects/:pid/decisions', async (c) => {
  const ctx = (await projectCtx(c, c.req.param('pid'))) as service.DecisionCtx;
  return c.json({ items: await service.list(ctx) });
});

decisionRoutes.post('/projects/:pid/decisions', async (c) => {
  const ctx = writer((await projectCtx(c, c.req.param('pid'))) as service.DecisionCtx);
  const r = await service.create(ctx, await parseJson(c, createDecisionInput));
  return c.json(r.body, r.status);
});

decisionRoutes.get('/decisions/:id', async (c) => {
  const ctx = await decisionCtx(c);
  return c.json(await service.detail(ctx, c.req.param('id')));
});

decisionRoutes.patch('/decisions/:id', async (c) => {
  const ctx = writer(await decisionCtx(c));
  const r = await service.update(ctx, c.req.param('id'), await parseJson(c, updateDecisionInput));
  return c.json(r.body, r.status);
});

decisionRoutes.post('/decisions/:id/open', async (c) => {
  const ctx = writer(await decisionCtx(c));
  const r = await service.open(ctx, c.req.param('id'), await parseJson(c, openDecisionInput));
  return c.json(r.body, r.status);
});

decisionRoutes.post('/decisions/:id/withdraw', async (c) => {
  const ctx = writer(await decisionCtx(c));
  const r = await service.withdraw(ctx, c.req.param('id'), await parseJson(c, withdrawDecisionInput));
  return c.json(r.body, r.status);
});

/** Entscheidung festhalten – nur über diesen Weg, nie über PATCH */
decisionRoutes.post('/decisions/:id/record', async (c) => {
  const ctx = await decisionCtx(c);
  const r = await service.decide(ctx, c.req.param('id'), await parseJson(c, decideRequestInput));
  return c.json(r.body, r.status);
});

decisionRoutes.post('/decisions/:id/tasks', async (c) => {
  const ctx = writer(await decisionCtx(c));
  const r = await service.toTask(ctx, c.req.param('id'), await parseJson(c, decisionTaskInput));
  return c.json(r.body, r.status);
});
