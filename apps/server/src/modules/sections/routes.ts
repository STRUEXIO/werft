import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import { createSectionInput, moveSectionInput, opIdSchema, updateSectionInput } from '@werft/contracts';

export const sections = new Hono<AppEnv>();
const opBody = z.object({ opId: opIdSchema });

/** Über die Abschnitts-ID das Projekt ermitteln – fremd und unbekannt sehen gleich aus (404) */
async function sectionCtx(c: Context<AppEnv>) {
  const id = c.req.param('id') ?? '';
  return { ctx: await entityCtx(c, 'section', id), id };
}

sections.post('/projects/:pid/sections', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.create(ctx, await parseJson(c, createSectionInput));
  return c.json(r.body, r.status);
});

sections.patch('/sections/:id', async (c) => {
  const { ctx, id } = await sectionCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateSectionInput));
  return c.json(r.body, r.status);
});

sections.post('/sections/:id/move', async (c) => {
  const { ctx, id } = await sectionCtx(c);
  const r = await service.move(ctx, id, await parseJson(c, moveSectionInput));
  return c.json(r.body, r.status);
});

sections.delete('/sections/:id', async (c) => {
  const { ctx, id } = await sectionCtx(c);
  const { opId } = await parseJson(c, opBody);
  const r = await service.dissolve(ctx, id, opId);
  return c.json(r.body, r.status);
});
