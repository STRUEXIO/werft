import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { markReadInput, notifyPrefsPatch, opIdSchema, pushSubscribeInput, reminderInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { hit } from '../../platform/ratelimit.js';
import { testPush } from './push.js';
import { notFound, parseJson, requestLanguage } from '../../app/errors.js';
import { eq } from 'drizzle-orm';
import { db, schema } from '../../platform/db/index.js';
import { requireEntity } from '../projects/policy.js';
import * as taskRepo from '../tasks/repository.js';
import * as service from './service.js';
import * as personal from './personal.js';
import { notifyDefaultsPatch } from '@werft/contracts';
import { requireAdminScope, requireInstanceAdmin } from '../workspaces/policy.js';
import * as preferences from './preferences.js';

export const notifications = new Hono<AppEnv>();
export const notificationsPublic = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

notifications.get('/notifications', async (c) => {
  const user = requireUser(c);
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 30) || 30));
  return c.json(await service.list(user.id, { before: c.req.query('before'), limit }));
});

notifications.get('/notifications/unread', async (c) => {
  const user = requireUser(c);
  return c.json({ unread: await service.unreadCount(user.id) });
});

notifications.post('/notifications/read', async (c) => {
  const user = requireUser(c);
  const r = await service.markRead(user, await parseJson(c, markReadInput));
  return c.json(r.body, r.status);
});

async function taskCtx(c: Context<AppEnv>) {
  const user = requireUser(c);
  const id = c.req.param('tid') ?? '';
  const projectId = uuid.test(id) ? await taskRepo.projectIdOfTask(db, id) : null;
  if (!projectId) throw notFound();
  const { project } = await requireEntity(user, 'task', id);
  return { user, taskId: id, ctx: { workspaceId: project.workspaceId, projectId: project.id } };
}

notifications.get('/tasks/:tid/follow', async (c) => {
  const { user, taskId } = await taskCtx(c);
  return c.json(await service.followState(db, taskId, user.id));
});

notifications.put('/tasks/:tid/follow', async (c) => {
  const { user, taskId, ctx } = await taskCtx(c);
  const r = await service.setFollow(user, ctx, taskId, await parseJson(c, z.object({ opId: opIdSchema, on: z.boolean() })));
  return c.json(r.body, r.status);
});

/* ---------- P23: Settings, Push Devices, Reminders ---------- */

notifications.get('/me/notify', async (c) => c.json(await personal.prefs(db, requireUser(c).id)));

notifications.get('/admin/notify', async c => {
  requireInstanceAdmin(requireUser(c));
  return c.json(await preferences.defaults(db));
});
notifications.patch('/admin/notify', async c => {
  const actor = requireUser(c); requireInstanceAdmin(actor);
  const r = await preferences.setDefaults(actor, await parseJson(c, notifyDefaultsPatch));
  return c.json(r.body, r.status);
});

/** ADR 0219: instance admins set a person’s notifications (without devices); the person sees a notice */
notifications.get('/admin/users/:uid/notify', async (c) => {
  requireAdminScope(requireUser(c), 'users');
  const [u] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, c.req.param('uid')));
  if (!u) throw notFound();
  return c.json(await personal.prefs(db, u.id, true));
});
notifications.patch('/admin/users/:uid/notify', async (c) => {
  const actor = requireUser(c); requireAdminScope(actor, 'users');
  const r = await personal.setPrefs(actor, await parseJson(c, notifyPrefsPatch), c.req.param('uid'));
  return c.json(r.body, r.status);
});

notifications.patch('/me/notify', async (c) => {
  const r = await personal.setPrefs(requireUser(c), await parseJson(c, notifyPrefsPatch));
  return c.json(r.body, r.status);
});

notifications.post('/me/push', async (c) => {
  const r = await personal.subscribe(requireUser(c), await parseJson(c, pushSubscribeInput));
  return c.json(r.body, r.status);
});

notifications.post('/me/push/test', async (c) => {
  const user = requireUser(c);
  const { endpoint } = await parseJson(c, pushSubscribeInput.pick({ endpoint: true }));
  await hit(`push-test:${user.id}`, 5, 60_000);
  return c.json({ result: await testPush(user.id, endpoint, requestLanguage(c)) });
});

notifications.post('/me/push/remove', async (c) => {
  const input = await parseJson(c, z.object({ opId: opIdSchema, id: z.uuid().optional(), endpoint: z.url().max(2000).optional() }));
  const r = await personal.unsubscribe(requireUser(c), input);
  return c.json(r.body, r.status);
});

notifications.get('/tasks/:tid/reminder', async (c) => {
  const { user, taskId } = await taskCtx(c);
  return c.json({ reminder: await personal.reminderOf(db, taskId, user.id) });
});

notifications.put('/tasks/:tid/reminder', async (c) => {
  const { user, taskId, ctx } = await taskCtx(c);
  const r = await personal.setReminder(user, ctx, taskId, await parseJson(c, reminderInput));
  return c.json({ reminder: r.body }, r.status);
});

/** Unsubscribe from the mail: GET shows a confirmation (open mail scanner links), POST orders from (also one-click) */
function page(title: string, body: string) {
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
  return `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5;color:#1d2433"><h1 style="font-size:1.4rem">${esc(title)}</h1>${body}</body></html>`;
}

notificationsPublic.get('/benachrichtigungen/abbestellen', (c) => {
  const u = c.req.query('u') ?? '';
  const s = c.req.query('s') ?? '';
  if (!personal.checkUnsubscribe(u, s)) return c.html(page('Link ungültig', '<p>Dieser Abbestell-Link stimmt nicht. Du kannst die Zusammenfassung im Eingang unter „Benachrichtigungen einstellen“ abschalten.</p>'), 404);
  const action = `?u=${encodeURIComponent(u)}&amp;s=${encodeURIComponent(s)}`;
  return c.html(
    page(
      'E-Mail-Zusammenfassung abbestellen?',
      `<p>Du bekommst dann keine Zusammenfassung mehr per E-Mail. Dein Eingang in Werft bleibt, wie er ist.</p><form method="post" action="${action}"><button style="font:inherit;padding:.6rem 1rem;border-radius:.5rem;border:0;background:#1f4e79;color:#fff;min-height:44px">Abbestellen</button></form>`,
    ),
  );
});

notificationsPublic.post('/benachrichtigungen/abbestellen', async (c) => {
  const u = c.req.query('u') ?? '';
  const s = c.req.query('s') ?? '';
  if (!personal.checkUnsubscribe(u, s)) return c.html(page('Link ungültig', '<p>Dieser Abbestell-Link stimmt nicht.</p>'), 404);
  await personal.digestOff(u);
  return c.html(page('Abbestellt', '<p>Du bekommst keine E-Mail-Zusammenfassung mehr. Wieder einschalten kannst du sie im Eingang unter „Benachrichtigungen einstellen“.</p>'));
});
