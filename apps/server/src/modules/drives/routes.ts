import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { driveLinkInput, drivePasswordInput, driveRootRefSchema, driveServiceAccountInput, driveServiceInput, driveServiceOAuthInput, opIdSchema, remoteCopyInput, uuidSchema } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson, requestLanguage } from '../../app/errors.js';
import { hit } from '../../platform/ratelimit.js';
import { entityCtx, projectCtx } from '../tasks/routes.js';
import * as service from './service.js';

/** ADR 0363: external storage – administration, personal connections, browsing in a project, opening linked files */
export const drivesRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = (c: Context<AppEnv>, name: string) => {
  const v = c.req.param(name) ?? '';
  if (!uuid.test(v)) throw notFound();
  return v;
};
const opBody = z.object({ opId: opIdSchema }).strict();
const accountUpdate = z
  .object({
    opId: opIdSchema,
    label: z.string().trim().min(1).max(80),
    roots: z.array(z.object({ label: z.string().trim().min(1).max(80), ref: driveRootRefSchema }).strict()).max(20),
    workspaceIds: z.array(uuidSchema).max(500).nullable(),
  })
  .strict();

/* administration (instance admins) */
drivesRoutes.get('/admin/drives', async (c) => c.json(await service.listServices(requireUser(c))));
drivesRoutes.post('/admin/drives', async (c) => {
  const r = await service.saveService(requireUser(c), null, await parseJson(c, driveServiceInput));
  return c.json(r.body, r.status);
});
drivesRoutes.put('/admin/drives/:id', async (c) => {
  const r = await service.saveService(requireUser(c), id(c, 'id'), await parseJson(c, driveServiceInput));
  return c.json(r.body, r.status);
});
drivesRoutes.post('/admin/drives/:id/remove', async (c) => c.json(await service.removeService(requireUser(c), id(c, 'id'), (await parseJson(c, opBody)).opId)));
drivesRoutes.get('/admin/drives/:id/accounts', async (c) => c.json(await service.listServiceAccounts(requireUser(c), id(c, 'id'))));
drivesRoutes.post('/admin/drives/:id/accounts', async (c) => {
  const user = requireUser(c);
  await hit(`drive-probe:${user.id}`, 20, 60_000);
  const r = await service.createServiceAccount(user, id(c, 'id'), await parseJson(c, driveServiceAccountInput));
  return c.json(r.body, r.status);
});
drivesRoutes.post('/admin/drives/:id/accounts/oauth', async (c) => c.json(await service.startServiceOAuth(requireUser(c), id(c, 'id'), await parseJson(c, driveServiceOAuthInput))));
drivesRoutes.put('/admin/drive-accounts/:aid', async (c) => c.json(await service.updateServiceAccount(requireUser(c), id(c, 'aid'), await parseJson(c, accountUpdate))));
drivesRoutes.post('/admin/drive-accounts/:aid/remove', async (c) => c.json(await service.removeServiceAccount(requireUser(c), id(c, 'aid'), (await parseJson(c, opBody)).opId)));

/* personal connections */
const page = (lang: string, ok: boolean) => {
  const de = lang !== 'en';
  const title = ok ? (de ? 'Verbunden' : 'Connected') : de ? 'Nicht verbunden' : 'Not connected';
  const text = ok
    ? de
      ? 'Das Konto ist verbunden. Du kannst dieses Fenster schließen und in Werft weiterarbeiten.'
      : 'The account is connected. You can close this window and continue in Werft.'
    : de
      ? 'Die Anmeldung wurde abgebrochen, ist abgelaufen oder wurde vom Dienst abgelehnt. Bitte in Werft noch einmal versuchen.'
      : 'Signing in was cancelled, has expired or was refused by the service. Please try again in Werft.';
  return `<!doctype html><html lang="${de ? 'de' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#18181b"><h1>${title}</h1><p>${text}</p></body></html>`;
};
drivesRoutes.get('/me/drives/oauth/callback', async (c) => {
  const lang = requestLanguage(c);
  try {
    if (c.req.query('error')) throw badRequest('Abgelehnt.');
    await service.finishOAuth(requireUser(c), c.req.query('state') ?? '', c.req.query('code') ?? '');
    return c.html(page(lang, true));
  } catch {
    return c.html(page(lang, false), 400);
  }
});
drivesRoutes.get('/me/drives', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json(await service.myDrives(requireUser(c)));
});
drivesRoutes.post('/me/drives/accounts/:aid/remove', async (c) => c.json(await service.disconnect(requireUser(c), id(c, 'aid'))));
drivesRoutes.post('/me/drives/:sid/password', async (c) => {
  const user = requireUser(c);
  await hit(`drive-probe:${user.id}`, 20, 60_000);
  return c.json(await service.connectPassword(user, id(c, 'sid'), await parseJson(c, drivePasswordInput)), 201);
});
drivesRoutes.post('/me/drives/:sid/oauth', async (c) => c.json(await service.startOAuth(requireUser(c), id(c, 'sid'))));

/* in a project */
drivesRoutes.get('/projects/:pid/drives', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  c.header('Cache-Control', 'private, no-store');
  return c.json(await service.projectDrives(ctx));
});
drivesRoutes.get('/projects/:pid/drives/:aid/roots', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  await hit(`drive-browse:${ctx.actor.id}`, 120, 60_000);
  return c.json(await service.roots(ctx, id(c, 'aid')));
});
drivesRoutes.get('/projects/:pid/drives/:aid/items', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  await hit(`drive-browse:${ctx.actor.id}`, 120, 60_000);
  const root = c.req.query('root') ?? '';
  const folder = c.req.query('folder') || null;
  if (!root || root.length > 400 || (folder && folder.length > 2000)) throw badRequest('Ungültiger Bereich.');
  return c.json(await service.list(ctx, id(c, 'aid'), root, folder));
});
drivesRoutes.post('/projects/:pid/files/external', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await service.linkItem(ctx, await parseJson(c, driveLinkInput));
  return c.json(r.body, r.status);
});

/* opening linked files */
const fileCtx = async (c: Context<AppEnv>) => ({ ctx: await entityCtx(c, 'file', id(c, 'fid')), fid: id(c, 'fid') });
drivesRoutes.get('/files/:fid/remote', async (c) => {
  const { ctx, fid } = await fileCtx(c);
  c.header('Cache-Control', 'private, no-store');
  c.header('Cache-Control', 'private, no-store');
  return c.json(await service.remoteStatus(ctx, fid));
});
drivesRoutes.get('/files/:fid/remote/content', async (c) => {
  const { ctx, fid } = await fileCtx(c);
  return service.remoteContent(ctx, fid, c.req.header('range'), c.req.query('inline') === '1');
});
drivesRoutes.post('/files/:fid/remote/copy', async (c) => {
  const { ctx, fid } = await fileCtx(c);
  const r = await service.remoteCopy(ctx, fid, (await parseJson(c, remoteCopyInput)).opId);
  return c.json(r.body, r.status);
});
