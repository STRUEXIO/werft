import { Hono } from 'hono';
import { mailPollInput, quarantineDiscardInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson, unprocessable } from '../../app/errors.js';
import { config } from '../../app/config.js';
import { hit } from '../../platform/ratelimit.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import * as service from './service.js';

/** Operation view (ADR 0068) – only instance admins, only operational data */
export const operationRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

operationRoutes.get('/admin/operations', async (c) => {
  requireInstanceAdmin(requireUser(c));
  c.header('Cache-Control', 'no-store');
  return c.json(await service.overview());
});

operationRoutes.post('/admin/operations/mail/poll', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  await parseJson(c, mailPollInput);
  if (!config.imap) throw unprocessable('Auf dieser Installation ist kein Mail-Eingang eingerichtet.');
  await hit(`mail-poll:${user.id}`, 3, 60_000);
  return c.json(await service.pollNow());
});

operationRoutes.delete('/admin/operations/quarantine/:id', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  const id = c.req.param('id');
  if (!uuid.test(id)) throw notFound();
  const r = await service.discardQuarantine(user, id, (await parseJson(c, quarantineDiscardInput)).opId);
  return c.json(r.body, r.status);
});
