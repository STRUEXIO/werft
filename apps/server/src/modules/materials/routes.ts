import { Hono, type Context } from 'hono';
import { createMaterialListInput, materialCountInput, opIdSchema, removeMaterialListInput, updateMaterialListInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import type { ResourcesCtx } from '../resources/service.js';
import * as service from './service.js';

/** ADR 0347: material and rental lists (resources tool) */
export const materialRoutes = new Hono<AppEnv>();
const mctx = async (c: Context<AppEnv>) => (await projectCtx(c, c.req.param('pid') ?? '')) as ResourcesCtx;
const file = (f: { name: string; type: string; data: Uint8Array }) => new Response(new Uint8Array(f.data), { headers: { 'content-type': f.type, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' } });

materialRoutes.get('/projects/:pid/materials', async (c) => c.json({ items: await service.list(await mctx(c)) }));
materialRoutes.post('/projects/:pid/materials', async (c) => {
  const r = await service.create(await mctx(c), await parseJson(c, createMaterialListInput));
  return c.json(r.body, r.status);
});
materialRoutes.get('/projects/:pid/materials/:id', async (c) => c.json(await service.detail(await mctx(c), c.req.param('id'))));
materialRoutes.patch('/projects/:pid/materials/:id', async (c) => {
  const r = await service.update(await mctx(c), c.req.param('id'), await parseJson(c, updateMaterialListInput));
  return c.json(r.body, r.status);
});
materialRoutes.post('/projects/:pid/materials/:id/count', async (c) => {
  const r = await service.count(await mctx(c), c.req.param('id'), await parseJson(c, materialCountInput));
  return c.json(r.body, r.status);
});
materialRoutes.post('/projects/:pid/materials/:id/remove', async (c) => {
  const r = await service.remove(await mctx(c), c.req.param('id'), (await parseJson(c, removeMaterialListInput)).opId);
  return c.json(r.body, r.status);
});
for (const fmt of ['xlsx', 'csv'] as const) materialRoutes.get(`/projects/:pid/materials/:id/export.${fmt}`, async (c) => file(await service.exportTable(await mctx(c), c.req.param('id'), fmt)));
materialRoutes.get('/projects/:pid/materials/:id/pdf', async (c) => {
  const f = await service.pdf(await mctx(c), c.req.param('id'), c.req.query('kind') === 'return' ? 'return' : 'pack', c.req.query('supplier')?.slice(0, 120) || null);
  return file({ ...f, type: 'application/pdf' });
});
materialRoutes.post('/projects/:pid/materials/:id/import', async (c) => {
  const ctx = await mctx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  if (!opId.success) throw badRequest('opId fehlt.');
  const data = new Uint8Array(await c.req.arrayBuffer());
  if (!data.length || data.length > 5 * 1024 * 1024) throw badRequest('Die Datei ist leer oder größer als 5 MB.');
  const r = await service.importTable(ctx, c.req.param('id'), { opId: opId.data, mode: c.req.query('mode') === 'replace' ? 'replace' : 'append', name: decodeURIComponent(c.req.header('x-file-name') ?? 'import.csv').slice(0, 200), data });
  return c.json(r.body, r.status);
});
