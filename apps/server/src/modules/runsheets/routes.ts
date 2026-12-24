import { Hono, type Context } from 'hono';
import { copyRunSheetInput, createRunSheetInput, opIdSchema, removeRunSheetInput, runSheetLiveInput, updateRunSheetInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, parseJson } from '../../app/errors.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** ADR 0342: run sheets in the events tool (reading by area, writing and running live for leads and members) */
export const runSheetRoutes = new Hono<AppEnv>();
const sheetCtx = async (c: Context<AppEnv>) => (await entityCtx(c, 'runsheet', c.req.param('id') ?? '')) as service.RunSheetCtx;

runSheetRoutes.get('/projects/:pid/runsheets', async (c) => {
  const ctx = (await projectCtx(c, c.req.param('pid'))) as service.RunSheetCtx;
  return c.json({ items: await service.list(ctx) });
});
runSheetRoutes.post('/projects/:pid/runsheets', async (c) => {
  const ctx = (await projectCtx(c, c.req.param('pid'))) as service.RunSheetCtx;
  const r = await service.create(ctx, await parseJson(c, createRunSheetInput));
  return c.json(r.body, r.status);
});
runSheetRoutes.get('/runsheets/:id', async (c) => c.json(await service.detail(await sheetCtx(c), c.req.param('id'))));
runSheetRoutes.patch('/runsheets/:id', async (c) => {
  const r = await service.update(await sheetCtx(c), c.req.param('id'), await parseJson(c, updateRunSheetInput));
  return c.json(r.body, r.status);
});
runSheetRoutes.post('/runsheets/:id/copy', async (c) => {
  const r = await service.copy(await sheetCtx(c), c.req.param('id'), await parseJson(c, copyRunSheetInput));
  return c.json(r.body, r.status);
});
runSheetRoutes.post('/runsheets/:id/live', async (c) => {
  const r = await service.live(await sheetCtx(c), c.req.param('id'), await parseJson(c, runSheetLiveInput));
  return c.json(r.body, r.status);
});
runSheetRoutes.post('/runsheets/:id/remove', async (c) => {
  const r = await service.remove(await sheetCtx(c), c.req.param('id'), (await parseJson(c, removeRunSheetInput)).opId);
  return c.json(r.body, r.status);
});
/** ADR 0346: table export (Excel, CSV) and import (raw body like uploads; opId and mode in the query) */
for (const fmt of ['xlsx', 'csv'] as const)
  runSheetRoutes.get(`/runsheets/:id/export.${fmt}`, async (c) => {
    const f = await service.exportTable(await sheetCtx(c), c.req.param('id'), fmt);
    return new Response(new Uint8Array(f.data), { headers: { 'content-type': f.type, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' } });
  });
runSheetRoutes.post('/runsheets/:id/import', async (c) => {
  const ctx = await sheetCtx(c);
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const opId = opIdSchema.safeParse(c.req.query('opId'));
  const mode = c.req.query('mode') === 'replace' ? 'replace' : 'append';
  if (!opId.success) throw badRequest('opId fehlt.');
  const data = new Uint8Array(await c.req.arrayBuffer());
  if (!data.length || data.length > 5 * 1024 * 1024) throw badRequest('Die Datei ist leer oder größer als 5 MB.');
  const name = decodeURIComponent(c.req.header('x-file-name') ?? 'import.csv').slice(0, 200);
  const r = await service.importTable(ctx, c.req.param('id'), { opId: opId.data, mode, name, data });
  return c.json(r.body, r.status);
});
/** PDF for printing or sending on; `?who=` highlights one trade's rows */
runSheetRoutes.get('/runsheets/:id/pdf', async (c) => {
  const who = c.req.query('who')?.slice(0, 120) || null;
  const { name, data } = await service.pdf(await sheetCtx(c), c.req.param('id'), who);
  return new Response(new Uint8Array(data), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' } });
});
