import * as journal from '../journal/service.js';
import * as schedule from '../schedule/service.js';
import * as budget from '../budget/service.js';
import * as resources from '../resources/service.js';
import * as goals from '../goals/service.js';
import * as decisions from '../decisions/service.js';
import * as intake from '../intake/service.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { areaMemberInput, createAreaInput, moveAreaInput, opIdSchema, updateAreaInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { and, eq } from 'drizzle-orm';
import { db, schema, type Tx } from '../../platform/db/index.js';
import * as docs from '../docs/service.js';
import * as files from '../files/service.js';
import { requireEntity, requireProject } from '../projects/policy.js';
import * as talk from '../talk/service.js';
import * as polls from '../polls/service.js';
import * as tasks from '../tasks/service.js';
import * as service from './service.js';
import { retagArea } from '../access/service.js';

export const areaRoutes = new Hono<AppEnv>();
const opBody = z.object({ opId: opIdSchema });

async function ctxOf(c: Context<AppEnv>, projectId: string) {
  const actor = requireUser(c);
  const { project, role, access } = await requireProject(actor, projectId);
  return { actor, workspaceId: project.workspaceId, projectId: project.id, role, access };
}

/** Über die Bereichs-ID das Projekt ermitteln – fremd, unbekannt und verborgen = 404 */
async function areaCtx(c: Context<AppEnv>) {
  const actor = requireUser(c);
  const id = c.req.param('id') ?? '';
  const { project, role, access } = await requireEntity(actor, 'area', id);
  return { ctx: { actor, workspaceId: project.workspaceId, projectId: project.id, role, access }, id };
}

areaRoutes.get('/projects/:pid/areas', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  return c.json({ items: await service.areas(db, ctx.projectId, ctx.access) });
});

areaRoutes.post('/projects/:pid/areas', async (c) => {
  const ctx = await ctxOf(c, c.req.param('pid'));
  const r = await service.createArea(ctx, await parseJson(c, createAreaInput));
  return c.json(r.body, r.status);
});

areaRoutes.patch('/areas/:id', async (c) => {
  const { ctx, id } = await areaCtx(c);
  const r = await service.updateArea(ctx, id, await parseJson(c, updateAreaInput));
  return c.json(r.body, r.status);
});

areaRoutes.post('/areas/:id/move', async (c) => {
  const { ctx, id } = await areaCtx(c);
  const r = await service.moveArea(ctx, id, await parseJson(c, moveAreaInput));
  return c.json(r.body, r.status);
});

/** Auflösen: Inhalte aller Werkzeuge wandern eine Ebene nach oben */
areaRoutes.delete('/areas/:id', async (c) => {
  const { ctx, id } = await areaCtx(c);
  const reassign = async (tx: Tx, from: string, to: string | null) => {
    await tasks.reassignArea(tx, ctx.projectId, from, to);
    await files.reassignArea(tx, ctx.projectId, from, to);
    await docs.reassignArea(tx, ctx.projectId, from, to);
    await talk.reassignArea(tx, ctx.projectId, from, to);
    await intake.reassignArea(tx, ctx.projectId, from, to);
    await schedule.reassignArea(tx, ctx.projectId, from, to);
    await decisions.reassignArea(tx, ctx.projectId, from, to);
    await budget.reassignArea(tx, ctx.projectId, from, to);
    await resources.reassignArea(tx, ctx.projectId, from, to);
    await goals.reassignArea(tx, ctx.projectId, from, to);
    await journal.reassignArea(tx, ctx.projectId, from, to);
    await polls.reassignArea(tx, ctx.projectId, from, to);
    await tx.update(schema.projectContact).set({ areaId: to }).where(and(eq(schema.projectContact.projectId, ctx.projectId), eq(schema.projectContact.areaId, from)));
    await retagArea(tx, ctx.projectId, from, to);
  };
  const r = await service.dissolveArea(ctx, id, (await parseJson(c, opBody)).opId, reassign);
  return c.json(r.body, r.status);
});

areaRoutes.put('/areas/:id/members/:uid', async (c) => {
  const { ctx, id } = await areaCtx(c);
  const r = await service.setMember(ctx, id, c.req.param('uid'), await parseJson(c, areaMemberInput));
  return c.json(r.body, r.status);
});

areaRoutes.delete('/areas/:id/members/:uid', async (c) => {
  const { ctx, id } = await areaCtx(c);
  const r = await service.removeMember(ctx, id, c.req.param('uid'), (await parseJson(c, opBody)).opId);
  return c.json(r.body, r.status);
});
