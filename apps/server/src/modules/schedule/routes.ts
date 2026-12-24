import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { moveEventAreaInput, cancelEventInput, createEventInput, eventAreaInput, eventAttendeesInput, eventCompleteInput, eventResponseInput, eventTaskInput, movePreviewInput, opIdSchema, updateEventInput } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { forbidden, parseJson } from '../../app/errors.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import { calendarOf } from '../workspaces/calendar.js';

/** Dates & Expiry, Level 1 (ADR 0072). Reading by area (including guests), Writing management and members */
export const scheduleRoutes = new Hono<AppEnv>();

/** Guests only read (report: processing by management/coordination); members with profile checked `guardStage` */
function writer<T extends { role: string }>(ctx: T): T {
  if (ctx.role === 'guest') throw forbidden('Termine bearbeiten Projektleitung und Mitglieder.');
  return ctx;
}
const eventCtx = async (c: Context<AppEnv>) => (await entityCtx(c, 'event', c.req.param('id') ?? '')) as service.ScheduleCtx;

scheduleRoutes.get('/projects/:pid/events', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json({ items: await service.list(ctx.projectId, ctx.access), timeZone: (await calendarOf(ctx.workspaceId)).zone });
});

scheduleRoutes.post('/projects/:pid/events', async (c) => {
  const ctx = writer(await projectCtx(c, c.req.param('pid')));
  const r = await service.create(ctx, await parseJson(c, createEventInput));
  return c.json(r.body, r.status);
});

scheduleRoutes.get('/events/:id', async (c) => {
  const ctx = await eventCtx(c);
  return c.json(await service.detail(ctx, c.req.param('id')));
});

/** ADR 0089: Booking sequences before moving (does not change anything) */
scheduleRoutes.post('/events/:id/move-preview', async (c) => {
  const ctx = writer(await eventCtx(c));
  return c.json(await service.movePreview(ctx, c.req.param('id'), await parseJson(c, movePreviewInput)));
});
scheduleRoutes.patch('/events/:id', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.update(ctx, c.req.param('id'), await parseJson(c, updateEventInput));
  return c.json(r.body, r.status);
});

scheduleRoutes.post('/events/:id/cancel', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.cancel(ctx, c.req.param('id'), await parseJson(c, cancelEventInput));
  return c.json(r.body, r.status);
});

scheduleRoutes.put('/events/:id/area', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.setArea(ctx, c.req.param('id'), await parseJson(c, eventAreaInput));
  return c.json(r.body, r.status);
});

scheduleRoutes.post('/events/:id/tasks', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.toTask(ctx, c.req.param('id'), await parseJson(c, eventTaskInput));
  return c.json(r.body, r.status);
});

/* ADR 0101: Participation and “carried out” */
scheduleRoutes.put('/events/:id/attendees', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.setAttendees(ctx, c.req.param('id'), await parseJson(c, eventAttendeesInput));
  return c.json(r.body, r.status);
});
scheduleRoutes.post('/events/:id/response', async (c) => {
  const ctx = await eventCtx(c);
  const r = await service.respond(ctx, c.req.param('id'), await parseJson(c, eventResponseInput));
  return c.json(r.body, r.status);
});
scheduleRoutes.post('/events/:id/complete', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.complete(ctx, c.req.param('id'), await parseJson(c, eventCompleteInput));
  return c.json(r.body, r.status);
});

scheduleRoutes.delete('/events/:id', async (c) => {
  const ctx = writer(await eventCtx(c));
  const r = await service.remove(ctx, c.req.param('id'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId);
  return c.json(r.body, r.status);
});

scheduleRoutes.post('/events/:id/area-move', async c => {
  const ctx = writer(await eventCtx(c));
  const r = await service.moveArea(ctx, c.req.param('id'), await parseJson(c, moveEventAreaInput));
  return c.json(r.body, r.status);
});
