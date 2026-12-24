import { Hono } from 'hono';
import { z } from 'zod';
import { jiraConfigInput, jiraImportInput, jiraLinkInput, opIdSchema } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { projectCtx, taskCtx } from '../tasks/routes.js';
import * as service from './service.js';
import { jiraConn } from './client.js';

/** F10 (ADR 0293): Jira */
export const jiraRoutes = new Hono<AppEnv>();
const json = <T extends { body: unknown; status: 200 | 201 }>(c: { json: (b: unknown, s: 200 | 201) => Response }, r: T) => c.json(r.body, r.status);

jiraRoutes.get('/admin/integrations/jira', async (c) => c.json(await service.configDto(requireUser(c))));
jiraRoutes.put('/admin/integrations/jira', async (c) => c.json(await service.setConfig(requireUser(c), await parseJson(c, jiraConfigInput))));
jiraRoutes.delete('/admin/integrations/jira', async (c) => c.json(await service.removeConfig(requireUser(c), (await parseJson(c, z.object({ opId: opIdSchema }))).opId)));

jiraRoutes.get('/tasks/:tid/jira', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return c.json(await service.links(ctx, taskId));
});
jiraRoutes.post('/tasks/:tid/jira', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return json(c, await service.addLink(ctx, taskId, await parseJson(c, jiraLinkInput)));
});
jiraRoutes.delete('/tasks/:tid/jira/:key', async (c) => {
  const { ctx, taskId } = await taskCtx(c);
  return json(c, await service.removeLink(ctx, taskId, c.req.param('key'), (await parseJson(c, z.object({ opId: opIdSchema }))).opId));
});

jiraRoutes.get('/projects/:pid/jira-import', async (c) => c.json(await service.previewImport(await projectCtx(c, c.req.param('pid')), { projectKey: c.req.query('project'), includeDone: c.req.query('done') === '1' })));
jiraRoutes.post('/projects/:pid/jira-import', async (c) => json(c, await service.runImport(await projectCtx(c, c.req.param('pid')), await parseJson(c, jiraImportInput))));
/** whether Jira is connected (for showing link and import controls) */
jiraRoutes.get('/jira/status', async (c) => {
  requireUser(c);
  return c.json({ enabled: !!jiraConn() });
});
