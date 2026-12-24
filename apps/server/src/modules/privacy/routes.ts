import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { opIdSchema } from '@werft/contracts';
import { type AppEnv, requireUser } from '../../app/context.js';
import { forbidden, parseJson } from '../../app/errors.js';
import { auth } from '../../platform/auth.js';
import { hit } from '../../platform/ratelimit.js';
import * as privacy from './service.js';

const deleteInput = z.object({ opId: opIdSchema, confirmEmail: z.string().trim().min(3).max(320) }).strict();

/** Only with a browser session – never through an API or MCP access */
function sessionUser(c: Context<AppEnv>) {
  const user = requireUser(c);
  if (c.get('token')) throw forbidden('Dafür ist eine Anmeldung im Browser nötig.');
  return user;
}

function download(c: Context<AppEnv>, data: privacy.PersonalExport) {
  const name = `werft-daten-${String(data.account.name ?? 'konto').toLowerCase().replace(/[^a-z0-9äöüß]+/gi, '-').replace(/^-|-$/g, '') || 'konto'}-${data.exportedAt.slice(0, 10)}.json`;
  return c.body(JSON.stringify(data, null, 2), 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'cache-control': 'no-store',
  });
}

/** F14 (ADR 0287): export and deletion of a person's data */
export const privacyRoutes = new Hono<AppEnv>();

privacyRoutes.get('/me/data-export', async (c) => {
  const user = sessionUser(c);
  await hit(`data-export:${user.id}`, 5, 60 * 60_000);
  return download(c, await privacy.exportSelf(user));
});

privacyRoutes.get('/me/deletion', async (c) => c.json(await privacy.previewSelf(sessionUser(c))));

privacyRoutes.post('/me/deletion', async (c) => {
  const user = sessionUser(c);
  await hit(`account-delete:${user.id}`, 5, 15 * 60_000);
  const s = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
  const r = await privacy.deleteSelf(user, await parseJson(c, deleteInput), s ? new Date(s.session.createdAt) : null);
  // sessions are deleted with the account; the browser keeps only a cookie without meaning
  return c.json(r.body, r.status);
});

privacyRoutes.get('/admin/users/:id/data-export', async (c) => {
  const user = sessionUser(c);
  await hit(`data-export:${user.id}`, 20, 60 * 60_000);
  return download(c, await privacy.exportForAdmin(user, c.req.param('id')));
});

privacyRoutes.get('/admin/users/:id/deletion', async (c) => c.json(await privacy.previewForAdmin(sessionUser(c), c.req.param('id'))));

privacyRoutes.post('/admin/users/:id/deletion', async (c) => {
  const user = sessionUser(c);
  const r = await privacy.deleteForAdmin(user, c.req.param('id'), await parseJson(c, deleteInput));
  return c.json(r.body, r.status);
});
