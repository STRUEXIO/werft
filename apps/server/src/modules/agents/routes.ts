import './apiChat.js';
import { createChatTask, readChat, writeChat } from './chat.js';
import { usageRows } from './usage.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { agentAction, createTaskInput, opIdSchema } from '@werft/contracts';
import type { AppEnv } from '../../app/context.js';
import { config } from '../../app/config.js';
import { forbidden, notFound, parseJson } from '../../app/errors.js';
import { hit, clientIp } from '../../platform/ratelimit.js';
import { projectCtx, taskCtx } from '../tasks/routes.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { change, draftHistory, panel, reviewBody, testConnection } from './service.js';
import { redeem, dispatch } from './runner.js';

export const agentRoutes = new Hono<AppEnv>();
const paths = ['/tasks/:tid/agents', '/projects/:pid/agents'];
async function scope(c: Parameters<typeof taskCtx>[0]) {
  if (c.get('token')) throw forbidden();
  const pid = c.req.param('pid');
  const result = pid ? { ctx: { ...(await projectCtx(c, pid)), areaId: null }, taskId: undefined } : await taskCtx(c);
  const { ctx } = result;
  if (ctx.role === 'guest' || ctx.access.stage || ctx.access.tools) throw forbidden();
  const { role } = await requireWorkspace(ctx.actor, ctx.workspaceId);
  return { ...result, admin: role === 'admin' };
}
for (const path of paths) {
  agentRoutes.get(path, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    if (!config.agents) return c.json(null);
    return c.json(await panel(await scope(c)));
  });
  agentRoutes.post(path, async (c) => {
    if (!config.agents) throw notFound();
    c.header('Cache-Control', 'private, no-store');
    const access = await scope(c);
    const input = await parseJson(c, agentAction);
    if (input.action === 'pair') await hit('agent-create:' + access.ctx.actor.id, 20, 60000);
    return c.json((await change(access, input)).body);
  });
}
const chats = '/projects/:pid/agents/chat';
agentRoutes.get(chats, async c => {
  c.header('Cache-Control', 'private, no-store');
  if (!config.agents) throw notFound();
  const { ctx } = await scope(c);
  const id = z.uuid().optional().safeParse(c.req.query('agentId'));
  if (!id.success) throw notFound();
  return c.json(await readChat(ctx.actor.id, ctx.projectId, id.data));
});
agentRoutes.post(chats + '/task', async c => {
  c.header('Cache-Control', 'private, no-store');
  if (!config.agents) throw notFound();
  const { ctx } = await scope(c);
  const input = await parseJson(c, z.strictObject({
    opId: opIdSchema, agentId: z.uuid(), messageId: z.uuid(), listId: z.uuid(), areaId: z.uuid().nullable(),
    title: createTaskInput.shape.title, description: z.string().trim().max(4000),
    ruleRevision: z.uuid().nullable(), startOnAssign: z.boolean(), allowCodex: z.boolean(), target: agentAction.shape.target,
  }));
  return c.json((await createChatTask(ctx.actor.id, ctx.workspaceId, ctx.projectId, input)).body);
});
agentRoutes.post(chats, async c => {
  c.header('Cache-Control', 'private, no-store');
  if (!config.agents) throw notFound();
  const { ctx } = await scope(c);
  const input = await parseJson(c, z.union([
    z.strictObject({ opId: opIdSchema, agentId: z.uuid(), clear: z.literal(true) }),
    z.strictObject({ opId: opIdSchema, agentId: z.uuid(), text: z.string().trim().min(1).max(1000), target: agentAction.shape.target.unwrap() }),
    z.strictObject({ opId: opIdSchema, agentId: z.uuid(), text: z.string().trim().min(1).max(1000), allowCodex: z.literal(true) }),
  ]));
  await hit('agent-chat:' + ctx.actor.id, 30, 60000);
  return c.json((await writeChat(ctx.actor.id, ctx.workspaceId, ctx.projectId, input.agentId, input)).body);
});
agentRoutes.get('/tasks/:tid/agents/history/:runId', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const id = z.uuid().safeParse(c.req.param('runId'));
  if (!config.agents || !id.success) throw notFound();
  return c.json(await draftHistory(await scope(c), id.data));
});
agentRoutes.get('/tasks/:tid/agents/reviews/:runId', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const id = z.uuid().safeParse(c.req.param('runId'));
  if (!config.agents || !id.success) throw notFound();
  return c.json(await reviewBody(await scope(c), id.data));
});
agentRoutes.get('/projects/:pid/agents/usage', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  if (!config.agents) throw notFound();
  const { ctx, admin } = await scope(c);
  if (!admin) throw forbidden();
  const { workspaceId, projectId } = ctx;
  return c.json(await usageRows(workspaceId, projectId, c.req.query('days') === '30' ? 30 : 1));
});
agentRoutes.post('/projects/:pid/agents/test', async (c) => {
  if (!config.agents) throw notFound();
  c.header('Cache-Control', 'private, no-store');
  const access = await scope(c);
  const input = await parseJson(c, z.strictObject({ opId: opIdSchema, target: z.string().regex(/^[a-f0-9]{64}$/) }));
  return c.json(await testConnection(access, input));
});
export const runnerRoutes = new Hono();
runnerRoutes.post('/redeem', async (c) => {
  await hit('agent-redeem:' + clientIp(c), 10, 60000);
  const input = await parseJson(
    c,
    z.strictObject({
      code: z.string().regex(/^[a-f0-9]{16}$/),
      device: z.string().trim().min(1).max(64),
      credential: z.string().regex(/^[a-f0-9]{64}$/),
    })
  );
  return c.json(await redeem(input));
});
export const runnerInput = z.strictObject({
  opId: opIdSchema,
  action: z.enum(['heartbeat', 'context', 'claim', 'renew', 'question', 'result', 'fail']),
  chat: z.literal(true).optional(),
  chatId: z.uuid().optional(),
  runId: z.uuid().optional(),
  attempt: z.number().int().positive().optional(),
  text: z.string().trim().min(1).max(4000).optional(),
});
runnerRoutes.post('/work', async (c) => {
  c.header('Cache-Control', 'no-store');
  const key = c.req.header('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!key) throw forbidden();
  return c.json(await dispatch(key, await parseJson(c, runnerInput)));
});
