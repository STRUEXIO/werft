import { Hono } from 'hono';
import { setPinInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { forbidden, parseJson } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Audit F07: Seiten, Dateien und Themen an die Projektübersicht heften */
export const pinRoutes = new Hono<AppEnv>();

pinRoutes.get('/projects/:pid/pins', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await service.pinnedIds(db, ctx.projectId) });
});

pinRoutes.put('/projects/:pid/pins', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role === 'guest') throw forbidden();
  const r = await service.setPin(ctx, await parseJson(c, setPinInput));
  return c.json(r.body, r.status);
});
