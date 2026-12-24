import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { createFieldInput, createNamedContactInput, opIdSchema, updateFieldInput } from '@werft/contracts';
import * as contacts from './contacts.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { seesTool } from '../access/service.js';
import { projectCtx } from '../tasks/routes.js';
import * as repo from './repository.js';
import * as service from './service.js';
import { listsWithCounts } from '../tasks/repository.js';

/** Eigene Felder (P18, ADR 0021): verwalten wie Labels – Mitglieder, keine Gäste */
export const fieldRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

async function fieldCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.customField.projectId, listIds: schema.customField.listIds }).from(schema.customField).where(eq(schema.customField.id, id));
  if (!row) throw notFound();
  const ctx = await projectCtx(c, row.projectId);
  const visible = new Set((await listsWithCounts(db, row.projectId, ctx.access)).map(l => l.id));
  if (row.listIds && !row.listIds.some(id => visible.has(id))) throw notFound();
  return { ctx, id };
}

fieldRoutes.get('/projects/:pid/fields', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const visible = new Set((await listsWithCounts(db, ctx.projectId, ctx.access)).map(l => l.id));
  return c.json({ items: await repo.visibleFields(db, ctx.projectId, visible, ctx.access) });
});

/**
 * ADR 0240: Terminfeld – welche Termine schon Aufgaben haben („vergeben“), nur sichtbare, nicht archivierte Aufgaben.
 * Für die Auswahl im Feld: so sieht man, welcher Termin einer Reihe noch kein Thema hat.
 */
fieldRoutes.get('/fields/:id/event-usage', async (c) => {
  const { ctx, id } = await fieldCtx(c);
  if (!seesTool(ctx.access, 'events')) return c.json({ items: [] });
  return c.json({ items: await repo.eventUsage(db, ctx.projectId, id, ctx.access) });
});

fieldRoutes.post('/projects/:pid/fields', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.create(ctx, await parseJson(c, createFieldInput));
  return c.json(r.body, r.status);
});

fieldRoutes.patch('/fields/:id', async (c) => {
  const { ctx, id } = await fieldCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateFieldInput));
  return c.json(r.body, r.status);
});

fieldRoutes.delete('/fields/:id', async (c) => {
  const { ctx, id } = await fieldCtx(c);
  const { opId } = await parseJson(c, opBody);
  const r = await service.remove(ctx, id, opId);
  return c.json(r.body, r.status);
});

/** ADR 0238: Namen für Kontaktfelder (Anzeige und Auswahl) – nur Namen, keine Kontaktdaten */
fieldRoutes.get('/projects/:pid/contact-names', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await contacts.contactNames(ctx) });
});

/** ADR 0238: Person (nur Name) für ein Kontaktfeld anlegen */
fieldRoutes.post('/projects/:pid/contact-names', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await contacts.createNamedContact(ctx, await parseJson(c, createNamedContactInput));
  return c.json(r.body, r.status);
});
