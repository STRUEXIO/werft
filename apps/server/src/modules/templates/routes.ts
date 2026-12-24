import { Hono } from 'hono';
import { z } from 'zod';
import { duplicateProjectInput, opIdSchema } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { notFound, parseJson } from '../../app/errors.js';
import { projectCtx } from '../tasks/routes.js';
import { requireWorkspace } from '../workspaces/policy.js';
import * as service from './service.js';

/** P17: Projekt duplizieren, Vorlagen (ADR 0020) – Gäste haben hier keinen Zugang */
export const templateRoutes = new Hono<AppEnv>();

templateRoutes.get('/workspaces/:wid/templates', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json({ items: await service.templates(c.req.param('wid'), user.id) });
});

templateRoutes.get('/projects/:pid/duplicate-info', async (c) => {
  const user = requireUser(c);
  return c.json(await service.duplicateInfo(await service.requireSource(user, c.req.param('pid'))));
});

templateRoutes.post('/projects/:pid/duplicate', async (c) => {
  const user = requireUser(c);
  const src = await service.requireSource(user, c.req.param('pid'));
  const input = await parseJson(c, duplicateProjectInput);
  const r = await service.duplicateProject(user, src, input);
  return c.json(r.body, r.status);
});

/** ADR 0104: als Vorlage veröffentlichen (neue unveränderliche Fassung) bzw. nicht mehr anbieten – Projektleitung */
templateRoutes.post('/projects/:pid/template-release', async (c) => {
  const user = requireUser(c);
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw notFound();
  const { opId } = await parseJson(c, z.object({ opId: opIdSchema }));
  return c.json(await service.publishTemplate(user, await service.requireSource(user, ctx.projectId), opId), 201);
});
templateRoutes.delete('/projects/:pid/template-release', async (c) => {
  const user = requireUser(c);
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw notFound();
  await service.unpublishTemplate(user, ctx.projectId);
  return c.json({ ok: true });
});

/** Eigene Vorlagen: vor dem Anbieten prüfen (Projektleitung) */
templateRoutes.get('/projects/:pid/template-check', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw notFound();
  return c.json(await service.templateCheck(ctx.projectId));
});
