import { Hono } from 'hono';
import { calDavProjectInput, createCalDavAccessInput, updateCalDavAccessInput } from '@werft/contracts';
import { type AppEnv, requireUser } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import * as access from './access.js';

/** ADR 0370: managing my CalDAV accesses (browser only – API tokens and CalDAV passwords never reach these routes) */
export const caldavRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f-]{36}$/;
const id = (v: string) => {
  if (!uuid.test(v)) throw notFound();
  return v;
};

caldavRoutes.get('/me/caldav', async (c) => c.json({ items: await access.listAccesses(requireUser(c)), server: access.serverUrl() }));
caldavRoutes.post('/me/caldav', async (c) => {
  const r = await access.createAccess(requireUser(c), await parseJson(c, createCalDavAccessInput));
  return c.json(r.body, r.status);
});
caldavRoutes.patch('/me/caldav/:id', async (c) => {
  const r = await access.updateAccess(requireUser(c), id(c.req.param('id')), await parseJson(c, updateCalDavAccessInput));
  return c.json(r.body, r.status);
});
caldavRoutes.put('/me/caldav/:id/projects/:pid', async (c) => {
  const { opId, on } = await parseJson(c, calDavProjectInput);
  const r = await access.toggleProject(requireUser(c), id(c.req.param('id')), id(c.req.param('pid')), on, opId);
  return c.json(r.body, r.status);
});
caldavRoutes.post('/me/caldav/:id/revoke', async (c) => c.json(await access.revokeAccess(requireUser(c), id(c.req.param('id')))));
