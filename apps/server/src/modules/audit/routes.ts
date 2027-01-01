import { Hono, type Context } from 'hono';
import { AUDIT_GROUPS, type AuditGroup } from '@werft/contracts';
import { type AppEnv, requireUser } from '../../app/context.js';
import { hit } from '../../platform/ratelimit.js';
import * as audit from './service.js';
import * as deliveries from './deliveries.js';

/** ADR 0281: audit log – instance (`/admin/audit`) and workspace (`/workspaces/:wid/audit`) */
export const auditRoutes = new Hono<AppEnv>();

const query = (c: Context<AppEnv>): audit.AuditQuery => {
  const g = c.req.query('group');
  const before = Number(c.req.query('before'));
  return {
    projectId: c.req.query('projectId') || undefined,
    from: c.req.query('from')?.slice(0, 30),
    to: c.req.query('to')?.slice(0, 30),
    group: (AUDIT_GROUPS as readonly string[]).includes(g ?? '') ? (g as AuditGroup) : undefined,
    actor: c.req.query('actor')?.trim().slice(0, 100) || undefined,
    before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
    limit: Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 100) || 100)),
  };
};
async function download(c: Context<AppEnv>, workspaceId: string | null) {
  const user = requireUser(c);
  await hit(`audit-export:${user.id}`, 10, 60_000);
  const format = c.req.query('format') === 'json' ? 'json' : 'csv';
  const f = await audit.exportLog(user, workspaceId, query(c), format);
  return c.body(f.body, 200, {
    'content-type': f.type,
    'content-disposition': `attachment; filename="werft-audit-${new Date().toISOString().slice(0, 10)}.${f.ext}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
}

auditRoutes.get('/admin/audit', async (c) => c.json(await audit.page(requireUser(c), null, query(c))));
auditRoutes.get('/admin/audit/export', (c) => download(c, null));
auditRoutes.get('/workspaces/:wid/audit', async (c) => c.json(await audit.page(requireUser(c), c.req.param('wid'), query(c))));
auditRoutes.get('/workspaces/:wid/audit/export', (c) => download(c, c.req.param('wid')));

/* ADR 0300: delivery log – instance, workspace and own mails */
const dquery = (c: Context<AppEnv>): deliveries.DeliveryQuery => {
  const before = Number(c.req.query('before'));
  return {
    from: c.req.query('from')?.slice(0, 30),
    to: c.req.query('to')?.slice(0, 30),
    channel: deliveries.parseChannel(c.req.query('channel')),
    status: deliveries.parseStatus(c.req.query('status')),
    recipient: c.req.query('recipient')?.trim().slice(0, 100) || undefined,
    before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
    limit: Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 100) || 100)),
  };
};
async function ddownload(c: Context<AppEnv>, target: 'instance' | { workspaceId: string }) {
  const user = requireUser(c);
  await hit(`audit-export:${user.id}`, 10, 60_000);
  const format = c.req.query('format') === 'json' ? 'json' : 'csv';
  const f = await deliveries.exportLog(user, target, dquery(c), format);
  return c.body(f.body, 200, {
    'content-type': f.type,
    'content-disposition': `attachment; filename="werft-versand-${new Date().toISOString().slice(0, 10)}.${f.ext}"`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
}
auditRoutes.get('/admin/deliveries', async (c) => c.json(await deliveries.page(requireUser(c), 'instance', dquery(c))));
auditRoutes.get('/admin/deliveries/export', (c) => ddownload(c, 'instance'));
auditRoutes.get('/workspaces/:wid/deliveries', async (c) => c.json(await deliveries.page(requireUser(c), { workspaceId: c.req.param('wid') }, dquery(c))));
auditRoutes.get('/workspaces/:wid/deliveries/export', (c) => ddownload(c, { workspaceId: c.req.param('wid') }));
auditRoutes.get('/me/deliveries', async (c) => c.json(await deliveries.page(requireUser(c), 'me', dquery(c))));
