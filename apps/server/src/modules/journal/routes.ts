import { checkRef } from '../links/service.js';
import { LINK_KINDS } from '@werft/contracts';
import { canWrite } from './policy.js';
import { exportData, htmlProtocol, csvProtocol, xlsxProtocol } from './export.js';
import { statistics } from './statistics.js';
import { z } from 'zod';
import { badRequest } from '../../app/errors.js';
import { Hono } from 'hono';
import { moveBusinessAreaInput, createJournalCommentInput, createJournalInput, opIdSchema, updateJournalInput } from '@werft/contracts';
import * as comments from './comments.js';
import type { AppEnv } from '../../app/context.js';
import { parseJson, notFound } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import { projectCtx, entityCtx } from '../tasks/routes.js';
import * as service from './service.js';
import * as repo from './repository.js';
export const journalRoutes = new Hono<AppEnv>();
journalRoutes.get('/projects/:pid/statistics', async c => {
  const day = z.iso.date().safeParse(c.req.query('today')); if (!day.success) throw badRequest('Bitte ein gültiges Datum angeben.');
  return c.json(await statistics(await projectCtx(c, c.req.param('pid')), day.data, c.req.query('area')));
});
journalRoutes.get('/projects/:pid/journal/export', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const opts = c.req.query(), format = opts.format ?? 'html';
  if (!['html','xlsx','csv'].includes(format)) throw badRequest('Unbekanntes Exportformat.');
  const data = await exportData(ctx, opts);
  c.header('Cache-Control', 'no-store'); c.header('X-Content-Type-Options', 'nosniff');
  if (format === 'html') return c.json({ html: htmlProtocol(data, opts), count: data.items.length });
  c.header('Content-Disposition', `attachment; filename="Projektprotokoll.${format}"`);
  c.header('Content-Type', format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8');
  return c.body(format === 'xlsx' ? new Uint8Array(xlsxProtocol(data)) : csvProtocol(data));
});
journalRoutes.get('/projects/:pid/journal/source', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); canWrite(ctx);
  const ref = z.object({ kind: z.enum(LINK_KINDS), id: z.uuid() }).safeParse(c.req.query());
  if (!ref.success) throw badRequest('Ungültige Herkunft.');
  const at = await checkRef(db as never, ctx, ref.data); return c.json({ areaId: at.areaId });
});
journalRoutes.get('/projects/:pid/journal', async c => c.json(await repo.list(await projectCtx(c, c.req.param('pid')), c.req.query('archived') === '1', c.req.query())));
journalRoutes.get('/journal/:id', async c => {
  const ctx = await entityCtx(c, 'journal', c.req.param('id'));
  const row = await repo.get(db, ctx, c.req.param('id')); if (!row) throw notFound();
  return c.json((await repo.dto(db, [row]))[0]);
});
journalRoutes.post('/projects/:pid/journal', async c => { const r = await service.create(await projectCtx(c, c.req.param('pid')), await parseJson(c, createJournalInput)); return c.json(r.body, r.status); });
journalRoutes.patch('/journal/:id', async c => { const r = await service.update(await entityCtx(c, 'journal', c.req.param('id')), c.req.param('id'), await parseJson(c, updateJournalInput)); return c.json(r.body, r.status); });

journalRoutes.post('/journal/:id/area-move',async c=>{const ctx=await entityCtx(c,'journal',c.req.param('id'));const r=await service.moveArea(ctx,c.req.param('id'),await parseJson(c,moveBusinessAreaInput));return c.json(r.body,r.status);});

// Gleicher versionierter Schreibweg für die explizite Bereichszuordnung.
journalRoutes.put('/journal/:id/area', async c => { const input = await parseJson(c, updateJournalInput); if (input.areaId === undefined) throw badRequest('Bitte einen Bereich angeben.'); const r = await service.update(await entityCtx(c, 'journal', c.req.param('id')), c.req.param('id'), { opId: input.opId, expectedVersion: input.expectedVersion, areaId: input.areaId }); return c.json(r.body, r.status); });

/* ADR 0220: Kommentare am Eintrag */
journalRoutes.get('/journal/:id/comments', async c => {
  const ctx = await entityCtx(c, 'journal', c.req.param('id'));
  return c.json({ items: await comments.list(ctx.projectId, c.req.param('id')) });
});
journalRoutes.post('/journal/:id/comments', async c => {
  const ctx = await entityCtx(c, 'journal', c.req.param('id'));
  const r = await comments.create(ctx, c.req.param('id'), await parseJson(c, createJournalCommentInput));
  return c.json(r.body, r.status);
});
journalRoutes.delete('/journal/:id/comments/:cid', async c => {
  const ctx = await entityCtx(c, 'journal', c.req.param('id'));
  if (!z.string().uuid().safeParse(c.req.param('cid')).success) throw notFound();
  const r = await comments.remove(ctx, c.req.param('id'), c.req.param('cid'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});
