import { Hono, type Context } from 'hono';
import { createInspectionInput, opIdSchema, removeInspectionInput, signInspectionInput, updateInspectionInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson } from '../../app/errors.js';
import * as files from '../../platform/files.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** ADR 0339: on-site inspection protocols (files tool; reading by area, writing for leads and members) */
export const inspectionRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const inspectionCtx = async (c: Context<AppEnv>) => (await entityCtx(c, 'inspection', c.req.param('id') ?? '')) as service.InspectionCtx;

inspectionRoutes.get('/projects/:pid/inspections', async (c) => {
  const ctx = (await projectCtx(c, c.req.param('pid'))) as service.InspectionCtx;
  return c.json({ items: await service.list(ctx) });
});

inspectionRoutes.post('/projects/:pid/inspections', async (c) => {
  const ctx = (await projectCtx(c, c.req.param('pid'))) as service.InspectionCtx;
  const r = await service.create(ctx, await parseJson(c, createInspectionInput));
  return c.json(r.body, r.status);
});

inspectionRoutes.get('/inspections/:id', async (c) => c.json(await service.detail(await inspectionCtx(c), c.req.param('id'))));

inspectionRoutes.patch('/inspections/:id', async (c) => {
  const ctx = await inspectionCtx(c);
  const r = await service.update(ctx, c.req.param('id'), await parseJson(c, updateInspectionInput));
  return c.json(r.body, r.status);
});

/** Photo as raw body like attachments (`x-werft-upload` forces a preflight), opId in the query */
inspectionRoutes.post('/inspections/:id/photos', async (c) => {
  const ctx = await inspectionCtx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  const upload = await files.receive(c.req.raw.body, Math.min(files.maxUploadBytes(), 40 * 1024 * 1024));
  const r = await service.addPhoto(ctx, c.req.param('id'), opId.data, upload);
  return c.json(r.body, r.status);
});

inspectionRoutes.get('/inspections/:id/photos/:photoId', async (c) => {
  const ctx = await inspectionCtx(c);
  const photoId = c.req.param('photoId');
  if (!uuid.test(photoId)) throw notFound();
  const data = await service.photo(ctx, c.req.param('id'), photoId, c.req.query('size') === 'thumb');
  return new Response(new Uint8Array(data), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
});

inspectionRoutes.post('/inspections/:id/sign', async (c) => {
  const ctx = await inspectionCtx(c);
  const r = await service.sign(ctx, c.req.param('id'), await parseJson(c, signInspectionInput));
  return c.json(r.body, r.status);
});

inspectionRoutes.post('/inspections/:id/remove', async (c) => {
  const ctx = await inspectionCtx(c);
  const r = await service.remove(ctx, c.req.param('id'), (await parseJson(c, removeInspectionInput)).opId);
  return c.json(r.body, r.status);
});
