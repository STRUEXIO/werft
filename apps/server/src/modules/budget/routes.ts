import { Hono } from 'hono';
import { z } from 'zod';
import { setAllocationInput, budgetSettingsInput, createBudgetLineInput, createCommitmentInput, createExpenseInput, opIdSchema, updateBudgetLineInput, updateCommitmentInput, updateExpenseInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { projectCtx, taskCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Budget & Kosten (ADR 0082) – Recht und Bereich prüft der Dienst */
export const budgetRoutes = new Hono<AppEnv>();
const bctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.BudgetCtx;

budgetRoutes.get('/projects/:pid/budget', async (c) => c.json(await service.overview(await bctx(c))));
budgetRoutes.get('/projects/:pid/budget/files', async (c) => c.json({ items: await service.fileChoices(await bctx(c), c.req.query('q')) }));
budgetRoutes.put('/projects/:pid/budget/settings', async (c) => {
  const r = await service.setBasis(await bctx(c), await parseJson(c, budgetSettingsInput));
  return c.json(r.body, r.status);
});
budgetRoutes.post('/projects/:pid/budget/lines', async (c) => {
  const r = await service.createLine(await bctx(c), await parseJson(c, createBudgetLineInput));
  return c.json(r.body, r.status);
});
budgetRoutes.patch('/projects/:pid/budget/lines/:id', async (c) => {
  const r = await service.updateLine(await bctx(c), c.req.param('id'), await parseJson(c, updateBudgetLineInput));
  return c.json(r.body, r.status);
});
budgetRoutes.delete('/projects/:pid/budget/lines/:id', async (c) => {
  const r = await service.removeLine(await bctx(c), c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});
budgetRoutes.post('/projects/:pid/budget/lines/:id/commitments', async (c) => {
  const r = await service.createCommitment(await bctx(c), c.req.param('id'), await parseJson(c, createCommitmentInput));
  return c.json(r.body, r.status);
});
budgetRoutes.patch('/projects/:pid/budget/commitments/:id', async (c) => {
  const r = await service.updateCommitment(await bctx(c), c.req.param('id'), await parseJson(c, updateCommitmentInput));
  return c.json(r.body, r.status);
});
budgetRoutes.post('/projects/:pid/budget/lines/:id/expenses', async (c) => {
  const r = await service.createExpense(await bctx(c), c.req.param('id'), await parseJson(c, createExpenseInput));
  return c.json(r.body, r.status);
});
budgetRoutes.patch('/projects/:pid/budget/expenses/:id', async (c) => {
  const r = await service.updateExpense(await bctx(c), c.req.param('id'), await parseJson(c, updateExpenseInput));
  return c.json(r.body, r.status);
});

/** 0.144: Ausgabe aus Zeitkosten nach Aufgaben */
budgetRoutes.get('/projects/:pid/budget/expenses/:id/time', async (c) => c.json(await service.expenseTimeBreakdown(await bctx(c), c.req.param('id'))));

/** ADR 0116: Kosten an einer Aufgabe (nur Budget-Berechtigte; Aufgabe muss sichtbar sein) */
budgetRoutes.get('/tasks/:tid/costs', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  if (!service.seesBudget(ctx)) throw notFound();
  return c.json(await service.taskCosts(ctx as service.BudgetCtx, taskId));
});

/** ADR 0139: Anteil einer Position für eine Aufgabe */
budgetRoutes.put('/projects/:pid/budget/lines/:id/allocations/:tid', async (c) => {
  const r = await service.setAllocation(await bctx(c), c.req.param('id'), c.req.param('tid'), await parseJson(c, setAllocationInput));
  return c.json(r.body, r.status);
});
