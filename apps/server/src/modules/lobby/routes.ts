import { Hono } from 'hono';
import { lobbyDropSuggestInput, lobbyEventsQuery, lobbyLayoutInput, lobbyNewsSummaryInput, lobbyNoteInput, lobbyTasksQuery } from '@werft/contracts';
import { z } from 'zod';
import { requireUser, type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { hit } from '../../platform/ratelimit.js';
import * as service from './service.js';

/** ADR 0332: Lobby-Widgets */
export const lobbyRoutes = new Hono<AppEnv>();
const wid = (c: { req: { param: (k: string) => string } }) => z.uuid().parse(c.req.param('wid'));

lobbyRoutes.get('/workspaces/:wid/lobby', async (c) => c.json(await service.layoutDto(requireUser(c), wid(c))));
lobbyRoutes.put('/workspaces/:wid/lobby', async (c) => c.json(await service.saveLayout(requireUser(c), wid(c), (await parseJson(c, lobbyLayoutInput)).layout)));
lobbyRoutes.delete('/workspaces/:wid/lobby', async (c) => c.json(await service.resetLayout(requireUser(c), wid(c))));
lobbyRoutes.put('/workspaces/:wid/lobby/default', async (c) => c.json(await service.saveDefault(requireUser(c), wid(c), (await parseJson(c, lobbyLayoutInput)).layout)));
lobbyRoutes.delete('/workspaces/:wid/lobby/default', async (c) => c.json(await service.saveDefault(requireUser(c), wid(c), null)));
lobbyRoutes.get('/workspaces/:wid/lobby/greeting', async (c) => c.json(await service.greeting(requireUser(c), wid(c))));
lobbyRoutes.get('/workspaces/:wid/lobby/tasks', async (c) => {
  const o = lobbyTasksQuery.parse(c.req.query());
  return c.json(await service.tasks(requireUser(c), wid(c), o));
});
lobbyRoutes.get('/workspaces/:wid/lobby/events', async (c) => {
  const q = lobbyEventsQuery.parse(c.req.query());
  return c.json(await service.events(requireUser(c), wid(c), q.days, q.project));
});
lobbyRoutes.post('/workspaces/:wid/lobby/drop-suggest', async (c) => {
  const user = requireUser(c);
  await hit(`ai:${user.id}`, 20, 10 * 60_000);
  return c.json(await service.suggestProject(user, wid(c), (await parseJson(c, lobbyDropSuggestInput)).names));
});

/* ADR 0333 */
lobbyRoutes.get('/workspaces/:wid/lobby/waiting', async (c) => c.json(await service.waiting(requireUser(c), wid(c), z.uuid().optional().parse(c.req.query('project') || undefined))));
lobbyRoutes.post('/workspaces/:wid/lobby/news/summary', async (c) => {
  const user = requireUser(c);
  await hit(`ai:${user.id}`, 20, 10 * 60_000);
  return c.json(await service.newsSummary(user, wid(c), (await parseJson(c, lobbyNewsSummaryInput)).days));
});
lobbyRoutes.get('/workspaces/:wid/lobby/note', async (c) => c.json(await service.getNote(requireUser(c), wid(c))));
lobbyRoutes.put('/workspaces/:wid/lobby/note', async (c) => c.json(await service.saveNote(requireUser(c), wid(c), await parseJson(c, lobbyNoteInput))));
