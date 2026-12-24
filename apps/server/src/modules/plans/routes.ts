import { Hono, type Context } from 'hono';
import { copyPlanInput, createPlanInput, opIdSchema, removePlanInput, updatePlanInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** ADR 0357: plans tool (seating, room and site plans) */
export const planRoutes = new Hono<AppEnv>();
const pctx = async (c: Context<AppEnv>) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.PlanCtx;

planRoutes.get('/projects/:pid/plans', async (c) => {
  const ctx = await pctx(c);
  return c.json({ items: await service.list(ctx), canDraw: service.canDraw(ctx) });
});
planRoutes.post('/projects/:pid/plans', async (c) => {
  const r = await service.create(await pctx(c), await parseJson(c, createPlanInput));
  return c.json(r.body, r.status);
});
planRoutes.get('/projects/:pid/plans/:id', async (c) => c.json(await service.detail(await pctx(c), c.req.param('id'))));
planRoutes.patch('/projects/:pid/plans/:id', async (c) => {
  const r = await service.update(await pctx(c), c.req.param('id'), await parseJson(c, updatePlanInput));
  return c.json(r.body, r.status);
});
planRoutes.post('/projects/:pid/plans/:id/copy', async (c) => {
  const r = await service.copy(await pctx(c), c.req.param('id'), await parseJson(c, copyPlanInput));
  return c.json(r.body, r.status);
});
planRoutes.post('/projects/:pid/plans/:id/remove', async (c) => {
  const r = await service.remove(await pctx(c), c.req.param('id'), (await parseJson(c, removePlanInput)).opId);
  return c.json(r.body, r.status);
});
/** background picture: raw body like uploads (opId in the query); the browser turns PDF pages into images first */
planRoutes.post('/projects/:pid/plans/:id/background', async (c) => {
  const ctx = await pctx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  const data = new Uint8Array(await c.req.arrayBuffer());
  if (!data.length || data.length > 20 * 1024 * 1024) throw badRequest('Das Bild ist leer oder größer als 20 MB.');
  const r = await service.setBackground(ctx, c.req.param('id'), { opId: opId.data, data });
  return c.json(r.body, r.status);
});
planRoutes.post('/projects/:pid/plans/:id/background/remove', async (c) => {
  const r = await service.clearBackground(await pctx(c), c.req.param('id'), (await parseJson(c, removePlanInput)).opId);
  return c.json(r.body, r.status);
});
planRoutes.get('/projects/:pid/plans/:id/background', async (c) => {
  const data = await service.background(await pctx(c), c.req.param('id'), c.req.query('size') === 'thumb');
  return new Response(new Uint8Array(data), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
});
planRoutes.get('/projects/:pid/plans/:id/pdf', async (c) => {
  const { name, data } = await service.pdf(await pctx(c), c.req.param('id'));
  return new Response(new Uint8Array(data), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' } });
});
