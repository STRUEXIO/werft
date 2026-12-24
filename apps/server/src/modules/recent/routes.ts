import { Hono } from 'hono';
import { z } from 'zod';
import { opIdSchema, touchRecentInput, uuidSchema } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, parseJson } from '../../app/errors.js';
import * as service from './service.js';

/** Briefing „Arbeitsfreude“ AF14: „Weiterarbeiten“ – zuletzt selbst geöffnete Inhalte */
export const recentRoutes = new Hono<AppEnv>();

recentRoutes.get('/me/recent', async (c) => {
  const ws = uuidSchema.safeParse(c.req.query('workspace'));
  if (!ws.success) throw badRequest('workspace fehlt.');
  return c.json({ items: await service.recent(requireUser(c).id, ws.data) });
});

recentRoutes.post('/me/recent', async (c) => {
  const r = await service.touch(requireUser(c), await parseJson(c, touchRecentInput));
  return c.json(r.body, r.status);
});

recentRoutes.delete('/me/recent', async (c) => {
  const r = await service.clear(requireUser(c), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});
