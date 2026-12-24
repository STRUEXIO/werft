import { Hono } from 'hono';
import { externalLockInput, externalRevokeInput, externalUnlockInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import * as service from './service.js';

/** W10: External accesses – Overview, individual revocation, emergency blocking per project (rights: `scopeOf`) */
export const externalRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

externalRoutes.get('/external-access', async (c) => c.json(await service.list(requireUser(c))));

externalRoutes.post('/external-access/revoke', async (c) => {
  const actor = requireUser(c);
  const { opId, id } = await parseJson(c, externalRevokeInput);
  return c.json(await service.revoke(actor, id, opId));
});

externalRoutes.get('/projects/:pid/external-lock', async (c) => {
  if (!uuid.test(c.req.param('pid'))) throw notFound();
  return c.json(await service.lockPreview(requireUser(c), c.req.param('pid')));
});

externalRoutes.post('/projects/:pid/external-lock', async (c) => {
  if (!uuid.test(c.req.param('pid'))) throw notFound();
  const r = await service.lock(requireUser(c), c.req.param('pid'), await parseJson(c, externalLockInput));
  return c.json(r.body, r.status);
});

externalRoutes.delete('/projects/:pid/external-lock', async (c) => {
  if (!uuid.test(c.req.param('pid'))) throw notFound();
  const { opId } = await parseJson(c, externalUnlockInput);
  const r = await service.unlock(requireUser(c), c.req.param('pid'), opId);
  return c.json(r.body, r.status);
});
