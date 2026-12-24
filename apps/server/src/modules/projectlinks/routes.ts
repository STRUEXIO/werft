import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { createProjectLinkInput, joinProjectLinkInput, opIdSchema, updateProjectLinkInput } from '@werft/contracts';
import type { AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** Abnahme 0.58 N01 (ADR 0055): Projektlinks verwalten – nur die Projektleitung (sonst 404) */
export const projectLinkRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const opBody = z.object({ opId: opIdSchema });

async function leadCtx(c: Context<AppEnv>) {
  const ctx = await projectCtx(c, c.req.param('pid') ?? '');
  if (ctx.role !== 'lead') throw notFound();
  return ctx;
}
const linkId = (c: Context<AppEnv>) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  return id;
};

projectLinkRoutes.get('/projects/:pid/project-links', async (c) => c.json({ items: await service.list(await leadCtx(c)) }));

projectLinkRoutes.post('/projects/:pid/project-links', async (c) => {
  const ctx = await leadCtx(c);
  const r = await service.create(ctx, await parseJson(c, createProjectLinkInput));
  return c.json(r.body, r.status);
});

projectLinkRoutes.patch('/projects/:pid/project-links/:id', async (c) => {
  const ctx = await leadCtx(c);
  const r = await service.update(ctx, linkId(c), await parseJson(c, updateProjectLinkInput));
  return c.json(r.body, r.status);
});

projectLinkRoutes.delete('/projects/:pid/project-links/:id', async (c) => {
  const ctx = await leadCtx(c);
  const r = await service.revoke(ctx, linkId(c), (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});

/* ---------- Öffentlich: der Link ist der Einstieg ---------- */

export const projectLinkPublic = new Hono<AppEnv>();
const quiet = { 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'cache-control': 'private, no-store' };

projectLinkPublic.get('/pl/:token', async (c) => {
  await hit(`plink:${clientIp(c)}`, 120, 60_000);
  const v = await service.preview(c.req.param('token'), c.get('user'));
  if (!v) throw notFound('Dieser Link ist ungültig, abgelaufen oder wurde zurückgezogen.');
  return c.json(v, 200, quiet);
});

projectLinkPublic.post('/pl/:token/join', async (c) => {
  const token = c.req.param('token');
  await hit(`plink-join:${clientIp(c)}`, 20, 60_000);
  const input = await parseJson(c, joinProjectLinkInput);
  // Passwort-Versuche je Adresse und Link begrenzen (Durchprobieren)
  if (input.password !== undefined) await hit(`plink-pw:${clientIp(c)}:${token.slice(0, 12)}`, 10, 15 * 60_000);
  const r = await service.join(token, input, c.get('user'), { ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null });
  const headers = new Headers({ 'content-type': 'application/json; charset=UTF-8', ...quiet });
  if (r.cookie) headers.append('set-cookie', r.cookie);
  return new Response(JSON.stringify(r.body), { status: r.cookie ? 201 : 200, headers });
});
