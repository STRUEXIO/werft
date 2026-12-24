import { Hono } from 'hono';
import { myDayInput, myDayOrderInput, myDayPrefsInput } from '@werft/contracts';
import { config } from '../../app/config.js';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest, notFound, parseJson } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import { requireEntity } from '../projects/policy.js';
import * as taskRepo from '../tasks/repository.js';
import * as service from './service.js';

export const myday = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

myday.get('/me/day', async (c) => {
  const user = requireUser(c);
  return c.json(await service.myDayOf(user, service.zoneOr(c.req.query('tz'), config.timeZone)));
});

/** 0.156 (ADR 0158): Bausteine (Agenda, Wartet auf mich, Weiterarbeiten) und persönliche Einstellungen */
myday.get('/me/day/blocks', async (c) => {
  const user = requireUser(c);
  const today = c.req.query('today') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw badRequest('Bitte das heutige Datum angeben (today=JJJJ-MM-TT).');
  return c.json(await service.dayBlocks(user, today, service.zoneOr(c.req.query('tz'), config.timeZone)));
});

myday.put('/me/day/prefs', async (c) => {
  const r = await service.saveDayPrefs(requireUser(c), await parseJson(c, myDayPrefsInput));
  return c.json(r.body, r.status);
});

myday.put('/me/day/order', async (c) => {
  const r = await service.orderMyDay(requireUser(c), await parseJson(c, myDayOrderInput));
  return c.json(r.body, r.status);
});

myday.put('/tasks/:tid/my-day', async (c) => {
  const user = requireUser(c);
  const id = c.req.param('tid');
  const projectId = uuid.test(id) ? await taskRepo.projectIdOfTask(db, id) : null;
  if (!projectId) throw notFound();
  const { project } = await requireEntity(user, 'task', id);
  const r = await service.setMyDay(user, { workspaceId: project.workspaceId, projectId: project.id }, id, await parseJson(c, myDayInput));
  return c.json(r.body, r.status);
});
