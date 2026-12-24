import { guardExecute } from '../access/guests.js';
import { stageOf } from '../access/service.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { entityCtx } from '../tasks/routes.js';
import * as service from './service.js';
import { createChecklistInput, moveChecklistInput, opIdSchema, updateChecklistInput } from '@werft/contracts';
import * as taskRepo from '../tasks/repository.js';

export const checklists = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

async function taskCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('tid') ?? '';
  const projectId = uuid.test(id) ? await taskRepo.projectIdOfTask(db, id) : null;
  if (!projectId) throw notFound();
  return { ctx: await entityCtx(c, 'task', id), taskId: id };
}

async function itemCtx(c: Context<AppEnv>) {
  const id = c.req.param('id') ?? '';
  return { ctx: await entityCtx(c, 'checklist', id), id };
}

checklists.get('/tasks/:tid/checklist', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json({ items: await service.list(ctx.projectId, taskId) });
});

checklists.post('/tasks/:tid/checklist', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.create(ctx, taskId, await parseJson(c, createChecklistInput));
  return c.json(r.body, r.status);
});

checklists.patch('/checklist/:id', async (c) => {
  const { ctx, id } = await itemCtx(c);
  const input = await parseJson(c, updateChecklistInput);
  guardExecute(stageOf(ctx.access), input.patch, 'checklist');
  const r = await service.update(ctx, id, input);
  return c.json(r.body, r.status);
});

checklists.post('/checklist/:id/move', async (c) => {
  const { ctx, id } = await itemCtx(c);
  const r = await service.move(ctx, id, await parseJson(c, moveChecklistInput));
  return c.json(r.body, r.status);
});

// Über die Aufgabe adressiert: nach dem Aufwerten gibt es den Punkt nicht mehr, eine Wiederholung (Antwortverlust)
// muss trotzdem das gespeicherte Ergebnis bekommen
checklists.post('/tasks/:tid/checklist/:id/promote', async (c) => {
  const { ctx } = await taskCtx(c);
  const id = c.req.param('id');
  if (!uuid.test(id)) throw notFound();
  const { opId } = await parseJson(c, opBody);
  const r = await service.promote(ctx, id, opId);
  return c.json(r.body, r.status);
});

checklists.delete('/checklist/:id', async (c) => {
  const { ctx, id } = await itemCtx(c);
  const { opId } = await parseJson(c, opBody);
  const r = await service.remove(ctx, id, opId);
  return c.json(r.body, r.status);
});
