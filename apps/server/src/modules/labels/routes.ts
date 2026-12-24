import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import { createLabelInput, opIdSchema, updateLabelInput } from '@werft/contracts';

export const labels = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

async function labelCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.label.projectId }).from(schema.label).where(eq(schema.label.id, id));
  if (!row) throw notFound();
  return { ctx: await projectCtx(c, row.projectId), id };
}

labels.post('/projects/:pid/labels', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.create(ctx, await parseJson(c, createLabelInput));
  return c.json(r.body, r.status);
});

labels.patch('/labels/:id', async (c) => {
  const { ctx, id } = await labelCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateLabelInput));
  return c.json(r.body, r.status);
});

labels.delete('/labels/:id', async (c) => {
  const { ctx, id } = await labelCtx(c);
  const { opId } = await parseJson(c, opBody);
  const r = await service.remove(ctx, id, opId);
  return c.json(r.body, r.status);
});
