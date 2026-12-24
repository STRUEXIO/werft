import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  assignAreaInput,
  moveBusinessAreaInput,
  createMessageInput,
  createPostInput,
  createTopicInput,
  opIdSchema,
  recordDecisionInput,
  setResultInput,
  talkReactInput,
  talkReadInput,
  talkSettingsInput,
  talkToTaskInput,
  updateTalkBodyInput,
  updateTopicInput,
  aiActionStateInput,
} from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

import { talkFiles } from './fileRoutes.js';
import { afterTalk } from '../ai/talkMention.js';
export const talkRoutes = new Hono<AppEnv>();
talkRoutes.route('/', talkFiles);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

const ctxOf = projectCtx;

/** Der Projektchat gehört zu „Allgemein“ (P15): wer das nicht sieht, findet ihn nicht */
async function chatCtx(c: Context<AppEnv>, projectId: string) {
  const ctx = await projectCtx(c, projectId);
  if (!ctx.access.general) throw notFound();
  return ctx;
}

/** Über die ID eines Themas, einer Antwort oder Nachricht das Projekt ermitteln – fremd, unbekannt und verborgen = 404 */
async function byId(c: Context<AppEnv>, kind: service.TalkKind) {
  const id = c.req.param('id') ?? '';
  return { ctx: await entityCtx(c, kind, id), id };
}

/* ---------- Stand und Einstellungen ---------- */

talkRoutes.get('/projects/:pid/talk', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  return c.json(await service.state(ctx.projectId, ctx.actor.id, ctx.access));
});

talkRoutes.put('/projects/:pid/talk/settings', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const r = await service.setLevel(ctx, await parseJson(c, talkSettingsInput));
  return c.json(r.body, r.status);
});

talkRoutes.post('/projects/:pid/talk/read', async (c) => {
  const ctx = await chatCtx(c, c.req.param('pid'));
  const input = await parseJson(c, talkReadInput);
  const r = await service.readChat(ctx, input.opId, input.at);
  return c.json(r.body, r.status);
});

/* ---------- Themen ---------- */

talkRoutes.get('/projects/:pid/topics', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  return c.json({ items: await service.topics(ctx.projectId, ctx.actor.id, c.req.query('state') === 'resolved' ? 'resolved' : 'open', ctx.access) });
});

talkRoutes.post('/projects/:pid/topics', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const r = await service.createTopic(ctx, await parseJson(c, createTopicInput));
  return c.json(r.body, r.status);
});

talkRoutes.get('/topics/:id', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const d = await service.topicDetail(ctx.projectId, id, ctx.actor.id, ctx.access);
  if (!d) throw notFound('Dieses Thema gibt es nicht mehr.');
  return c.json(d);
});

talkRoutes.patch('/topics/:id', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.updateTopic(ctx, id, await parseJson(c, updateTopicInput));
  return c.json(r.body, r.status);
});

/** Audit 0.36 F09: Entscheidung festhalten (Gäste ab Stufe „bearbeiten“, wie „als Aufgabe“) */
talkRoutes.post('/topics/:id/decisions', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.recordDecision(ctx, id, await parseJson(c, recordDecisionInput));
  return c.json(r.body, r.status);
});

/** Briefing AF24: Ergebnis festhalten/ändern bzw. zurücknehmen */
talkRoutes.put('/topics/:id/result', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.setResult(ctx, id, await parseJson(c, setResultInput));
  return c.json(r.body, r.status);
});

talkRoutes.delete('/topics/:id/result', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.setResult(ctx, id, await parseJson(c, z.object({ opId: opIdSchema })), true);
  return c.json(r.body, r.status);
});

talkRoutes.post('/topics/:id/area-move', async c => {
  const {ctx,id}=await byId(c,'topic');
  const r=await service.moveTopicArea(ctx,id,await parseJson(c,moveBusinessAreaInput));
  return c.json(r.body,r.status);
});

talkRoutes.put('/topics/:id/area', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.assignTopicArea(ctx, id, await parseJson(c, assignAreaInput));
  return c.json(r.body, r.status);
});

talkRoutes.delete('/topics/:id', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.removeTopic(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

talkRoutes.post('/topics/:id/read', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.readTopic(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

talkRoutes.post('/topics/:id/posts', async (c) => {
  const { ctx, id } = await byId(c, 'topic');
  const r = await service.createPost(ctx, id, await parseJson(c, createPostInput));
  if (r.status === 201) afterTalk(ctx.actor, 'post', ctx.projectId, r.body.id, r.body.body);
  return c.json(r.body, r.status);
});

talkRoutes.patch('/talk-posts/:id', async (c) => {
  const { ctx, id } = await byId(c, 'post');
  const r = await service.updatePost(ctx, id, await parseJson(c, updateTalkBodyInput));
  return c.json(r.body, r.status);
});

/* ADR 0328: suggestions of the AI under a reply or chat message */
talkRoutes.patch('/talk-posts/:id/actions/:aid', async (c) => {
  const { ctx, id } = await byId(c, 'post');
  const r = await service.settleTalkAction(ctx, 'post', id, c.req.param('aid'), await parseJson(c, aiActionStateInput));
  return c.json(r.body, r.status);
});
talkRoutes.patch('/talk-messages/:id/actions/:aid', async (c) => {
  const { ctx, id } = await byId(c, 'message');
  const r = await service.settleTalkAction(ctx, 'message', id, c.req.param('aid'), await parseJson(c, aiActionStateInput));
  return c.json(r.body, r.status);
});

talkRoutes.delete('/talk-posts/:id', async (c) => {
  const { ctx, id } = await byId(c, 'post');
  const r = await service.removePost(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/* ---------- Chat ---------- */

talkRoutes.get('/projects/:pid/chat', async (c) => {
  const ctx = await chatCtx(c, c.req.param('pid'));
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
  return c.json(await service.chat(ctx.projectId, { before: c.req.query('before'), limit }));
});

talkRoutes.post('/projects/:pid/chat', async (c) => {
  const ctx = await chatCtx(c, c.req.param('pid'));
  const r = await service.createMessage(ctx, await parseJson(c, createMessageInput));
  if (r.status === 201) afterTalk(ctx.actor, 'message', ctx.projectId, r.body.id, r.body.body);
  return c.json(r.body, r.status);
});

talkRoutes.patch('/talk-messages/:id', async (c) => {
  const { ctx, id } = await byId(c, 'message');
  const r = await service.updateMessage(ctx, id, await parseJson(c, updateTalkBodyInput));
  return c.json(r.body, r.status);
});

talkRoutes.delete('/talk-messages/:id', async (c) => {
  const { ctx, id } = await byId(c, 'message');
  const r = await service.removeMessage(ctx, id, (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/* ---------- Reaktionen und „als Aufgabe“ (für alle drei Arten) ---------- */

const paths = { topic: '/topics/:id', post: '/talk-posts/:id', message: '/talk-messages/:id' } as const;
for (const kind of ['topic', 'post', 'message'] as const) {
  talkRoutes.put(`${paths[kind]}/reactions`, async (c) => {
    const { ctx, id } = await byId(c, kind);
    const r = await service.react(ctx, kind, id, await parseJson(c, talkReactInput));
    return c.json(r.body, r.status);
  });
  talkRoutes.post(`${paths[kind]}/task`, async (c) => {
    const { ctx, id } = await byId(c, kind);
    const r = await service.toTask(ctx, kind, id, await parseJson(c, talkToTaskInput));
    return c.json(r.body, r.status);
  });
}
