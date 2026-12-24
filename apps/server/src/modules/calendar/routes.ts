import { Hono } from 'hono';
import { z } from 'zod';
import { opIdSchema } from '@werft/contracts';
import type { AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

export const calendarRoutes = new Hono<AppEnv>();
const opBody = z.object({ opId: opIdSchema });

calendarRoutes.get('/projects/:pid/calendar-feed', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await service.feedState(ctx.projectId, ctx.actor.id));
});

calendarRoutes.post('/projects/:pid/calendar-feed', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.createFeed(ctx, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

calendarRoutes.delete('/projects/:pid/calendar-feed', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.revokeFeed(ctx, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/** Public (without registration): the secret address is the access */
export const calendarPublic = new Hono<AppEnv>();

calendarPublic.get('/ics/:file', async (c) => {
  await hit(`ics:${clientIp(c)}`, 120, 60_000);
  const token = c.req.param('file').replace(/\.ics$/, '');
  const body = await service.feedIcs(token);
  if (!body) throw notFound();
  return new Response(body, {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'inline; filename="werft.ics"',
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  });
});
