import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { createViewInput, opIdSchema, updateViewInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Gespeicherte Ansichten (P25) – auch für Gäste (nur persönlich) */
export const viewRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function viewCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.savedView.projectId }).from(schema.savedView).where(eq(schema.savedView.id, id));
  if (!row) throw notFound();
  return { ctx: await projectCtx(c, row.projectId), id };
}

viewRoutes.get('/projects/:pid/views', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await service.list(db, ctx) });
});

viewRoutes.post('/projects/:pid/views', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.create(ctx, await parseJson(c, createViewInput));
  return c.json(r.body, r.status);
});

viewRoutes.patch('/views/:id', async (c) => {
  const { ctx, id } = await viewCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateViewInput));
  return c.json(r.body, r.status);
});

viewRoutes.delete('/views/:id', async (c) => {
  const { ctx, id } = await viewCtx(c);
  const { opId } = await parseJson(c, z.object({ opId: opIdSchema }));
  const r = await service.remove(ctx, id, opId);
  return c.json(r.body, r.status);
});
