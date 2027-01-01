import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { aiActionStateInput, commentFilterSchema, commentTaskInput, createCommentInput, opIdSchema, reactInput, updateCommentInput } from '@werft/contracts';
import * as toTask from './toTask.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as taskRepo from '../tasks/repository.js';
import * as service from './service.js';

export const comments = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function taskCtx(c: Context<AppEnv>) {
  requireUser(c);
  const id = c.req.param('tid') ?? '';
  const projectId = uuid.test(id) ? await taskRepo.projectIdOfTask(db, id) : null;
  if (!projectId) throw notFound();
  return { ctx: await entityCtx(c, 'task', id), taskId: id };
}

async function commentCtx(c: Context<AppEnv>) {
  const id = c.req.param('cid') ?? '';
  return { ctx: await entityCtx(c, 'comment', id), id };
}

comments.get('/tasks/:tid/comments', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const filters = commentFilterSchema.safeParse(c.req.query());
  if (!filters.success) throw badRequest('Die Kommentarfilter sind ungültig.');
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
  return c.json(await service.list(ctx.projectId, taskId, { before: c.req.query('before'), limit, ...filters.data }));
});

const completeWithComment = createCommentInput.extend({ expectedVersion: z.number().int().positive() });
comments.post('/tasks/:tid/comments/complete', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.commentAndComplete(ctx, taskId, await parseJson(c, completeWithComment));
  return c.json(r.body, r.status);
});

comments.post('/tasks/:tid/comments', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  const r = await service.create(ctx, taskId, await parseJson(c, createCommentInput));
  return c.json(r.body, r.status);
});

/** ADR 0215: Task from comment (full or marked location), linked; optional note in progression */
comments.post('/comments/:cid/task', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await toTask.toTask(ctx, id, await parseJson(c, commentTaskInput));
  return c.json(r.body, r.status);
});

/** ADR 0215: effective default “Respond in the course” (Project → Workspace → Instance) */
comments.get('/projects/:pid/comment-task', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await toTask.defaults(ctx.projectId));
});

comments.patch('/comments/:cid', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.update(ctx, id, await parseJson(c, updateCommentInput));
  return c.json(r.body, r.status);
});

const opBody = z.object({ opId: opIdSchema });

comments.delete('/comments/:cid', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.remove(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

comments.post('/comments/:cid/restore', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.remove(ctx, id, (await parseJson(c, opBody)).opId, true);
  return c.json(r.body, r.status);
});

comments.post('/comments/:cid/reactions', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.react(ctx, id, await parseJson(c, reactInput));
  return c.json(r.body, r.status);
});

/** ADR 0325: suggestion of the AI taken over or dismissed */
comments.patch('/comments/:cid/actions/:aid', async (c) => {
  const { ctx, id } = await commentCtx(c);
  const r = await service.settleAction(ctx, id, c.req.param('aid'), await parseJson(c, aiActionStateInput));
  return c.json(r.body, r.status);
});
