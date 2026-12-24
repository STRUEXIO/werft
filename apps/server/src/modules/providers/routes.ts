import { Hono } from 'hono';
import { createProviderInput, opIdSchema, providerExperienceInput, removeProviderInput, updateProviderInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** ADR 0348: service provider directory (workspace) and its short form for projects */
export const providerRoutes = new Hono<AppEnv>();
providerRoutes.get('/workspaces/:ws/providers', async (c) => c.json({ items: await service.list(requireUser(c), c.req.param('ws')) }));
providerRoutes.post('/workspaces/:ws/providers', async (c) => {
  const r = await service.create(requireUser(c), c.req.param('ws'), await parseJson(c, createProviderInput));
  return c.json(r.body, r.status);
});
providerRoutes.patch('/workspaces/:ws/providers/:id', async (c) => {
  const r = await service.update(requireUser(c), c.req.param('ws'), c.req.param('id'), await parseJson(c, updateProviderInput));
  return c.json(r.body, r.status);
});
providerRoutes.post('/workspaces/:ws/providers/:id/experiences', async (c) => {
  const r = await service.addExperience(requireUser(c), c.req.param('ws'), c.req.param('id'), await parseJson(c, providerExperienceInput));
  return c.json(r.body, r.status);
});
providerRoutes.post('/workspaces/:ws/providers/:id/remove', async (c) => {
  const r = await service.remove(requireUser(c), c.req.param('ws'), c.req.param('id'), (await parseJson(c, removeProviderInput)).opId);
  return c.json(r.body, r.status);
});
/** Import (raw body like uploads; opId in the query): Excel, CSV or vCard */
providerRoutes.post('/workspaces/:ws/providers/import', async (c) => {
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  const data = new Uint8Array(await c.req.arrayBuffer());
  if (!data.length || data.length > 5 * 1024 * 1024) throw badRequest('Die Datei ist leer oder größer als 5 MB.');
  const name = decodeURIComponent(c.req.header('x-file-name') ?? 'import.csv').slice(0, 200);
  const r = await service.importFile(requireUser(c), c.req.param('ws'), { opId: opId.data, name, data });
  return c.json(r.body, r.status);
});
providerRoutes.get('/workspaces/:ws/providers/:id/access', async (c) => c.json({ items: await service.access(requireUser(c), c.req.param('ws'), c.req.param('id')) }));
providerRoutes.get('/workspaces/:ws/providers/:id/logo', async (c) => {
  const img = await service.logo(requireUser(c), c.req.param('ws'), c.req.param('id'));
  if (!img) return c.json({ code: 'not_found', message: 'Nicht gefunden.' }, 404);
  return new Response(new Uint8Array(img.bytes), { headers: { 'content-type': img.type, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
});
providerRoutes.get('/projects/:pid/providers', async (c) => c.json({ items: await service.forProject((await projectCtx(c, c.req.param('pid'))) as Parameters<typeof service.forProject>[0]) }));
