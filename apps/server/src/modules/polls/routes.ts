import { Hono } from 'hono';
import { closePollInput, createPollInput, opIdSchema, pollLinkInput, publicPollMeInput, publicPollVoteInput, reopenPollInput, updatePollInput, votePollInput } from '@werft/contracts';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { z } from 'zod';
import { type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Abstimmungen und Terminfindung (ADR 0307) – Rechte prüft der Dienst, die Werkzeug-Freigabe `guardTool` */
export const pollRoutes = new Hono<AppEnv>();
const pctx = async (c: Parameters<typeof projectCtx>[0]) => (await projectCtx(c, c.req.param('pid') ?? '')) as service.PollsCtx;
const json = <T extends { body: unknown; status: 200 | 201 }>(c: { json: (b: unknown, s: 200 | 201) => Response }, r: T) => c.json(r.body, r.status);
const opBody = z.object({ opId: opIdSchema });

pollRoutes.get('/projects/:pid/polls', async (c) => c.json(await service.list(await pctx(c))));
pollRoutes.get('/projects/:pid/polls/:id', async (c) => c.json(await service.detail(await pctx(c), c.req.param('id'))));
pollRoutes.post('/projects/:pid/polls', async (c) => json(c, await service.create(await pctx(c), await parseJson(c, createPollInput))));
pollRoutes.patch('/projects/:pid/polls/:id', async (c) => json(c, await service.update(await pctx(c), c.req.param('id'), await parseJson(c, updatePollInput))));
pollRoutes.put('/projects/:pid/polls/:id/vote', async (c) => json(c, await service.vote(await pctx(c), c.req.param('id'), await parseJson(c, votePollInput))));
pollRoutes.post('/projects/:pid/polls/:id/close', async (c) => json(c, await service.close(await pctx(c), c.req.param('id'), await parseJson(c, closePollInput))));
pollRoutes.post('/projects/:pid/polls/:id/reopen', async (c) => json(c, await service.reopen(await pctx(c), c.req.param('id'), await parseJson(c, reopenPollInput))));
pollRoutes.delete('/projects/:pid/polls/:id', async (c) => json(c, await service.remove(await pctx(c), c.req.param('id'), (await parseJson(c, opBody)).opId)));
pollRoutes.post('/projects/:pid/polls/:id/link', async (c) => json(c, await service.setLink(await pctx(c), c.req.param('id'), await parseJson(c, pollLinkInput))));

/* ---------- 0.301 (ADR 0308): öffentlich – abstimmen ohne Konto (eng begrenzt) ---------- */

export const pollPublic = new Hono<AppEnv>();
pollPublic.get('/a/:token', async (c) => {
  await hit(`poll-read:${clientIp(c)}`, 120, 60_000);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.json(await service.publicPoll(c.req.param('token')));
});
pollPublic.post('/a/:token/me', async (c) => {
  await hit(`poll-me:${clientIp(c)}`, 60, 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await service.publicMine(c.req.param('token'), await parseJson(c, publicPollMeInput)));
});
pollPublic.put('/a/:token/vote', async (c) => {
  await hit(`poll-vote:${clientIp(c)}`, 20, 10 * 60_000);
  await hit(`poll-vote:${c.req.param('token')}`, 500, 60 * 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await service.publicVote(c.req.param('token'), await parseJson(c, publicPollVoteInput)));
});
