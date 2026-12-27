import { groupDirectory } from '../agents/groupChat.js';
import { config } from '../../app/config.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { chatAccessInput, chatReceiptsInput, chatStatusInput, conversationInput, conversationPatch, conversationPrefs, messengerMessageInput, messengerEditInput, messengerReadInput, messengerReactionInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db, schema as s } from '../../platform/db/index.js';
import { conversationAccess, directory, requireChatWorkspace } from './policy.js';
import * as service from './service.js';
import * as repo from './repository.js';
import { heartbeat } from './presence.js';
import { messengerFiles } from './fileRoutes.js';
import { messengerCaptureInput } from '@werft/contracts';
import { projectCtx } from '../tasks/routes.js';
import { capture } from './capture.js';

export const messengerRoutes = new Hono<AppEnv>();
messengerRoutes.route('/messenger', messengerFiles);
messengerRoutes.post('/messenger/:id/messages/:mid/capture', async c => {
  await conversationAccess(requireUser(c), c.req.param('id'));
  const input = await parseJson(c, messengerCaptureInput), ctx = await projectCtx(c, input.projectId);
  const r = await capture(ctx, c.req.param('id'), c.req.param('mid'), input); return c.json(r.body, r.status);
});
messengerRoutes.get('/messenger', async c => c.json(await repo.inbox(requireUser(c))));
messengerRoutes.post('/messenger/heartbeat', async c => {
  const actor = requireUser(c), input = await parseJson(c, z.object({ tab: z.string().min(1).max(100), active: z.boolean() }));
  heartbeat(actor.id, input.tab, input.active); return c.json({ ok: true });
});
messengerRoutes.put('/messenger/receipts', async c => { const r = await service.setReceipts(requireUser(c), await parseJson(c, chatReceiptsInput)); return c.json(r.body, r.status); });
messengerRoutes.put('/messenger/status', async c => { const r = await service.setStatus(requireUser(c), await parseJson(c, chatStatusInput)); return c.json(r.body, r.status); });
messengerRoutes.get('/messenger/workspaces/:wid/people', async c => { const actor = requireUser(c), wid = c.req.param('wid'); await requireChatWorkspace(actor, wid); return c.json({ items: await repo.contacts(db, wid, actor.id) }); });
messengerRoutes.get('/messenger/access/:uid', async c => {
  const actor = requireUser(c), uid = c.req.param('uid');
  const rows = await db.select({ id: s.workspace.id, name: s.workspace.name }).from(s.workspace).innerJoin(s.workspaceMember, and(eq(s.workspaceMember.workspaceId, s.workspace.id), eq(s.workspaceMember.userId, uid)));
  const allowed = [];
  for (const ws of rows) { if (actor.isInstanceAdmin) allowed.push(ws); else { const [own] = await db.select().from(s.workspaceMember).where(and(eq(s.workspaceMember.workspaceId, ws.id), eq(s.workspaceMember.userId, actor.id), eq(s.workspaceMember.suspended, false))); if (own?.role === 'admin') allowed.push(ws); } }
  return c.json({ items: allowed });
});
messengerRoutes.get('/messenger/access/:uid/:wid', async c => c.json(await service.accessOptions(requireUser(c), c.req.param('wid'), c.req.param('uid'))));
messengerRoutes.put('/messenger/access/:uid/:wid', async c => { const r = await service.setAccess(requireUser(c), c.req.param('wid'), c.req.param('uid'), await parseJson(c, chatAccessInput)); return c.json(r.body, r.status); });
messengerRoutes.post('/messenger', async c => { const r = await service.create(requireUser(c), await parseJson(c, conversationInput)); return c.json(r.body, r.status); });
messengerRoutes.patch('/messenger/:id', async c => { const r = await service.update(requireUser(c), c.req.param('id'), await parseJson(c, conversationPatch)); return c.json(r.body, r.status); });
messengerRoutes.put('/messenger/:id/preferences', async c => { const r = await service.preferences(requireUser(c), c.req.param('id'), await parseJson(c, conversationPrefs)); return c.json(r.body, r.status); });
messengerRoutes.post('/messenger/:id/read', async c => { const r = await service.read(requireUser(c), c.req.param('id'), await parseJson(c, messengerReadInput)); return c.json(r.body, r.status); });
messengerRoutes.get('/messenger/:id/messages', async c => {
  const { c: conversation } = await conversationAccess(requireUser(c), c.req.param('id'));
  const before = z.coerce.number().int().positive().safeParse(c.req.query('before'));
  return c.json(await repo.messages(db, conversation.workspaceId, conversation.id, before.success ? before.data : undefined, c.req.query('q')?.trim().slice(0, 200)));
});
messengerRoutes.get('/messenger/:id/agents', async c => {
  c.header('Cache-Control', 'private, no-store');
  if (c.get('token') || !config.agents) throw notFound();
  return c.json(await groupDirectory(requireUser(c), c.req.param('id')));
});
messengerRoutes.post('/messenger/:id/messages', async c => {
  const input = await parseJson(c, messengerMessageInput);
  if (input.agent && (c.get('token') || !config.agents)) throw notFound();
  const r = await service.send(requireUser(c), c.req.param('id'), input);
  return c.json(r.body, r.status);
});
messengerRoutes.patch('/messenger/:id/messages/:mid', async c => { const r = await service.changeMessage(requireUser(c), c.req.param('id'), c.req.param('mid'), await parseJson(c, messengerEditInput)); return c.json(r.body, r.status); });
messengerRoutes.delete('/messenger/:id/messages/:mid', async c => { const r = await service.changeMessage(requireUser(c), c.req.param('id'), c.req.param('mid'), await parseJson(c, messengerEditInput), true); return c.json(r.body, r.status); });
messengerRoutes.put('/messenger/:id/messages/:mid/reactions', async c => { const r = await service.react(requireUser(c), c.req.param('id'), c.req.param('mid'), await parseJson(c, messengerReactionInput)); return c.json(r.body, r.status); });
async function avatar(uid: string) {
  const [u] = await db.select({ image: s.user.image }).from(s.user).where(eq(s.user.id, uid));
  const match = u?.image?.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/); if (!match) throw notFound();
  return new Response(new Uint8Array(Buffer.from(match[2]!, 'base64')), { headers: { 'content-type': match[1]!, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}
messengerRoutes.get('/messenger/workspaces/:wid/people/:uid/avatar', async c => {
  const actor = requireUser(c), wid = c.req.param('wid'), uid = c.req.param('uid'); await requireChatWorkspace(actor, wid);
  if (!(await directory(db, wid)).pair(actor.id, uid)) throw notFound(); return avatar(uid);
});
messengerRoutes.get('/messenger/:id/people/:uid/avatar', async c => {
  const { c: conversation } = await conversationAccess(requireUser(c), c.req.param('id'));
  const uid = c.req.param('uid'); if (!(await repo.memberIds(db, conversation.workspaceId, conversation.id)).includes(uid)) throw notFound(); return avatar(uid);
});
