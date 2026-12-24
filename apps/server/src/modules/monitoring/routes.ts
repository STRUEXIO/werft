import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { type AppEnv, requireUser } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { networkInput } from '@werft/contracts';
import * as monitoring from './service.js';
import { networkDto, setNetwork } from './network.js';

const socketOf = (c: Context) => (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? null;

const opInput = z.object({ opId: z.string().min(8).max(64) }).strict();

/** ADR 0283: monitoring token (instance admins) */
export const monitoringRoutes = new Hono<AppEnv>();
monitoringRoutes.get('/admin/monitoring', async (c) => c.json(await monitoring.dto(requireUser(c))));
monitoringRoutes.post('/admin/monitoring/token', async (c) => c.json(await monitoring.createToken(requireUser(c), (await parseJson(c, opInput)).opId)));
monitoringRoutes.post('/admin/monitoring/off', async (c) => c.json(await monitoring.removeToken(requireUser(c), (await parseJson(c, opInput)).opId)));

// ADR 0285: trusted proxies / client address
monitoringRoutes.get('/admin/network', async (c) => c.json(await networkDto(requireUser(c), c.req.raw.headers, socketOf(c))));
monitoringRoutes.put('/admin/network', async (c) => c.json(await setNetwork(requireUser(c), await parseJson(c, networkInput), c.req.raw.headers, socketOf(c))));

/** `/metrics` (outside /api, no session) */
export async function metricsHandler(c: Context) {
  await hit(`metrics:${clientIp(c)}`, 120, 60_000);
  const a = await monitoring.authorized(c.req.header('authorization'));
  if (a === 'off') return c.notFound();
  if (a === 'denied') return c.body('unauthorized\n', 401, { 'www-authenticate': 'Bearer' });
  return c.body(await monitoring.metricsText(), 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' });
}
