import { audit } from '../../platform/audit.js';
import { db } from '../../platform/db/index.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { moveBusinessAreaInput, createContactInput, createRegistrationInput, intakeRegistrationInput, opIdSchema, peopleAccessInput, promoteInput, updateContactInput, updateRegistrationInput, updateSeatingInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import * as seating from './seating.js';

/** Personen & Teilnahme (ADR 0080) – jede Route prüft das gesonderte Recht im Dienst */
export const peopleRoutes = new Hono<AppEnv>();
const pctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.PeopleCtx;

peopleRoutes.get('/projects/:pid/people/access', async (c) => c.json(await service.accessInfo(await pctx(c))));
peopleRoutes.put('/projects/:pid/people/access', async (c) => {
  const r = await service.setAccess(await pctx(c), await parseJson(c, peopleAccessInput));
  return c.json(r.body, r.status);
});
// ADR 0227: Beteiligte an Aufgaben (Zeilenhinweis, Filter, Verteilung)
peopleRoutes.get('/projects/:pid/task-contacts', async (c) => c.json({ items: await service.taskContacts(await pctx(c)) }));
peopleRoutes.get('/projects/:pid/people', async (c) => c.json({ items: await service.listContacts(await pctx(c), c.req.query('q')) }));
peopleRoutes.post('/projects/:pid/people', async (c) => {
  const r = await service.createContact(await pctx(c), await parseJson(c, createContactInput));
  return c.json(r.body, r.status);
});
const download = (c: { body: (b: string, s: 200, h: Record<string, string>) => Response }, f: { name: string; body: string }) =>
  c.body(f.body, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="export.csv"; filename*=UTF-8''${encodeURIComponent(f.name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120))}.csv`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
peopleRoutes.get('/projects/:pid/people/export.csv', async (c) => {
  const ctx = await pctx(c);
  const f = await service.exportContacts(ctx);
  await audit(db, { action: 'export.people', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, detail: { format: 'csv' } });
  return download(c, f);
});
peopleRoutes.get('/events/:id/registrations.csv', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  const f = await service.exportRegistrations(ctx, c.req.param('id'));
  await audit(db, { action: 'export.registrations', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, target: c.req.param('id'), detail: { format: 'csv' } });
  return download(c, f);
});
/** ADR 0250: profile picture – private, immutable per version (URL from the DTO) */
peopleRoutes.get('/projects/:pid/people/:id/photo', async (c) => {
  const photo = await service.contactPhoto(await pctx(c), c.req.param('id'));
  if (!photo) return c.json({ code: 'not_found', message: 'Nicht gefunden.' }, 404);
  return new Response(new Uint8Array(photo.bytes), { headers: { 'content-type': photo.type, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
});
peopleRoutes.get('/projects/:pid/people/:id', async (c) => c.json(await service.contactRegistrations(await pctx(c), c.req.param('id'))));
peopleRoutes.patch('/projects/:pid/people/:id', async (c) => {
  const r = await service.updateContact(await pctx(c), c.req.param('id'), await parseJson(c, updateContactInput));
  return c.json(r.body, r.status);
});
peopleRoutes.delete('/projects/:pid/people/:id', async (c) => {
  const r = await service.removeContact(await pctx(c), c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});

peopleRoutes.get('/events/:id/registrations', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  return c.json(await service.listRegistrations(ctx, c.req.param('id')));
});
peopleRoutes.post('/events/:id/registrations', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  const r = await service.createRegistration(ctx, c.req.param('id'), await parseJson(c, createRegistrationInput));
  return c.json(r.body, r.status);
});
/** ADR 0343: seating plan and guest list PDF (same access as the registrations) */
peopleRoutes.get('/events/:id/seating', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  return c.json(await seating.getSeating(ctx, c.req.param('id')));
});
peopleRoutes.patch('/events/:id/seating', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  const r = await seating.updateSeating(ctx, c.req.param('id'), await parseJson(c, updateSeatingInput));
  return c.json(r.body, r.status);
});
peopleRoutes.get('/events/:id/guests.pdf', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  const f = await seating.guestsPdf(ctx, c.req.param('id'));
  await audit(db, { action: 'export.registrations', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, target: c.req.param('id'), detail: { format: 'pdf' } });
  return new Response(new Uint8Array(f.data), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
});
peopleRoutes.get('/events/:id/cards.pdf', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  const f = await seating.cardsPdf(ctx, c.req.param('id'));
  await audit(db, { action: 'export.registrations', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, target: c.req.param('id'), detail: { format: 'cards' } });
  return new Response(new Uint8Array(f.data), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
});
peopleRoutes.post('/events/:id/promote', async (c) => {
  const ctx = (await entityCtx(c, 'event', c.req.param('id'))) as service.PeopleCtx;
  const r = await service.promote(ctx, c.req.param('id'), (await parseJson(c, promoteInput)).opId);
  return c.json(r.body, r.status);
});
peopleRoutes.patch('/projects/:pid/registrations/:id', async (c) => {
  const r = await service.updateRegistration(await pctx(c), c.req.param('id'), await parseJson(c, updateRegistrationInput));
  return c.json(r.body, r.status);
});
peopleRoutes.post('/intake/:id/registration', async (c) => {
  const ctx = (await entityCtx(c, 'intake', c.req.param('id'))) as service.PeopleCtx;
  const r = await service.takeover(ctx, c.req.param('id'), await parseJson(c, intakeRegistrationInput));
  return c.json(r.body, r.status);
});

peopleRoutes.post('/projects/:pid/people/:id/area-move', async c => {
  const ctx = await pctx(c), id = c.req.param('id');
  await service.authorizeAreaMove(ctx, id);
  const r = await service.moveArea(ctx, id, await parseJson(c, moveBusinessAreaInput));
  return c.json(r.body, r.status);
});
