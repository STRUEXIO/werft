import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../app/context.js';
import { notFound } from '../../app/errors.js';
import type { EntityKind } from '../access/service.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/**
 * ADR 0129: Living embedments – per call with the rights of the viewing person and only from the project of the
 * page (island: one page never shows content of another project, even if the person sees both).
 */
export const embedRoutes = new Hono<AppEnv>();

const scoped = async (c: Context<AppEnv>, kind: EntityKind) => {
  const ctx = await entityCtx(c, kind, c.req.param('id') ?? '');
  if (ctx.projectId !== c.req.param('pid')) throw notFound();
  return ctx;
};

embedRoutes.get('/projects/:pid/embeds/budget', async (c) => c.json(await service.budgetEmbed(await projectCtx(c, c.req.param('pid')))));
embedRoutes.get('/projects/:pid/embeds/tasks/:id', async (c) => c.json(await service.tasksEmbed(await scoped(c, 'list'), c.req.param('id'), c.req.query('filter') === 'all' ? 'all' : 'open', /^[0-9a-f-]{36}$/.test(c.req.query('status') ?? '') ? c.req.query('status')! : null)));
embedRoutes.get('/projects/:pid/embeds/event/:id', async (c) => c.json(await service.eventEmbed(await scoped(c, 'event'), c.req.param('id'))));
embedRoutes.get('/projects/:pid/embeds/file/:id', async (c) => c.json(await service.fileEmbed(await scoped(c, 'file'), c.req.param('id'))));
