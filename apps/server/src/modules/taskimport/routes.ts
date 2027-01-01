import { Hono } from 'hono';
import { z } from 'zod';
import { importTasksInput, kabaImportOptions, opIdSchema, uuidSchema } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, forbidden, parseJson, unprocessable } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import { findMatches } from './matches.js';
import * as service from './service.js';
import * as kaba from './kaba.js';

/** 0.63 “Several tasks at once” (ADR 0057) */
export const taskImportRoutes = new Hono<AppEnv>();

const matchInput = z.object({
  source: z.enum(['jira', 'asana']),
  ids: z.array(z.string().trim().min(1).max(200)).max(200),
});
taskImportRoutes.post('/projects/:pid/tasks/import/matches', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const { source, ids } = await parseJson(c, matchInput);
  return c.json({ items: await findMatches(ctx, source, ids) });
});

taskImportRoutes.post('/projects/:pid/tasks/import', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.importTasks(ctx, await parseJson(c, importTasksInput));
  return c.json(r.body, r.status);
});

const undoInput = z.object({ opId: opIdSchema, taskIds: z.array(uuidSchema).min(1).max(500) });
taskImportRoutes.post('/projects/:pid/tasks/import/undo', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  // Guests do not archive (ADR 0018: never delete)
  if (ctx.role === 'guest') throw forbidden();
  const r = await service.undoImport(ctx, await parseJson(c, undoInput));
  return c.json(r.body, r.status);
});

/**
 * ADR 0273: KaBa project export. Raw upload (`x-werft-upload: 1`); `preview=1` only reads. Options as JSON in the query
 * (`options`), checked against `kabaImportOptions`. Stateless: the package is read and checked again on import.
 */
taskImportRoutes.post('/projects/:pid/tasks/import/kaba', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role === 'guest') throw forbidden();
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const len = Number(c.req.header('content-length') ?? '0');
  if (len > kaba.KABA_LIMITS.bytes) throw badRequest('Das Paket ist zu groß (höchstens 200 MB).');
  const body = new Uint8Array(await c.req.arrayBuffer());
  if (!body.byteLength) throw badRequest('Die Datei ist leer.');
  const pkg = kaba.parseKabaPackage(body);
  if (c.req.query('preview') === '1') return c.json(await kaba.kabaPreview(ctx, pkg));
  let raw: unknown;
  try {
    raw = JSON.parse(c.req.query('options') ?? '');
  } catch {
    throw badRequest('Importoptionen fehlen.');
  }
  const opts = kabaImportOptions.safeParse(raw);
  if (!opts.success) throw unprocessable('Ungültige Importoptionen.');
  const r = await kaba.importKaba(ctx, pkg, opts.data);
  return c.json(r.body, r.status);
});
