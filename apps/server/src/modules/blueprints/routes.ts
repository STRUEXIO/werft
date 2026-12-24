import { Hono } from 'hono';
import { addModuleInput, installBlueprintInput, planBlueprintInput, setAnchorInput, setRoleInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { forbidden, notFound, parseJson } from '../../app/errors.js';
import { BLUEPRINT_KEY, blueprintIndustriesInput, daySchema } from '@werft/contracts';
import { requireWorkspace } from '../workspaces/policy.js';
import { projectCtx } from '../tasks/routes.js';
import * as projects from '../projects/repository.js';
import * as service from './service.js';
import * as manage from './manage.js';
import * as manageRepo from './manageRepository.js';
import { planManageInput, planTaskBindingInput, planModulePublishInput, planModuleApplyInput } from '@werft/contracts';

/** Vorlagenkatalog (ADR 0062): lesen für Mitglieder der Arbeitsgruppe (keine Gäste), Projektplan im Projekt */
export const blueprintRoutes = new Hono<AppEnv>();
const key = (k: string | undefined) => {
  if (!k || !BLUEPRINT_KEY.test(k)) throw notFound();
  return k;
};

blueprintRoutes.get('/workspaces/:wid/blueprints', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json({ items: await service.catalog(c.req.param('wid'), user.id) });
});

blueprintRoutes.get('/workspaces/:wid/blueprints/:key', async (c) => {
  await requireWorkspace(requireUser(c), c.req.param('wid'));
  return c.json(service.blueprint(key(c.req.param('key'))));
});

blueprintRoutes.post('/workspaces/:wid/blueprints/:key/plan', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  return c.json(await service.plan(user, c.req.param('wid'), key(c.req.param('key')), await parseJson(c, planBlueprintInput)));
});

blueprintRoutes.post('/workspaces/:wid/blueprints/:key/install', async (c) => {
  const user = requireUser(c);
  await requireWorkspace(user, c.req.param('wid'));
  const r = await service.install(user, c.req.param('wid'), key(c.req.param('key')), await parseJson(c, installBlueprintInput));
  return c.json(r.body, r.status);
});

/** ADR 0337: industries shown in the catalog – a decision of the instance administration */
blueprintRoutes.get('/admin/blueprint-industries', async (c) => c.json(await service.industriesDto(requireUser(c))));
blueprintRoutes.put('/admin/blueprint-industries', async (c) => c.json(await service.setIndustries(requireUser(c), await parseJson(c, blueprintIndustriesInput))));

/* ---------- im Projekt ---------- */

blueprintRoutes.get('/projects/:pid/plan/manage', async c => {
  return c.json(await manage.editable(await projectCtx(c, c.req.param('pid'))));
});
blueprintRoutes.get('/projects/:pid/plan/choices', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  return c.json({ items: await manageRepo.choices(ctx, (c.req.query('q') ?? '').slice(0, 100)) });
});
blueprintRoutes.post('/projects/:pid/plan/manage', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  const r = await manage.manage(ctx, await parseJson(c, planManageInput));
  return c.json(r.body, r.status);
});
blueprintRoutes.put('/projects/:pid/plan/bindings', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  const r = await manage.bindTask(ctx, await parseJson(c, planTaskBindingInput));
  return c.json(r.body, r.status);
});
blueprintRoutes.post('/projects/:pid/plan/bindings/preview', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  return c.json(await manage.previewBinding(ctx, await parseJson(c, planTaskBindingInput)));
});
blueprintRoutes.get('/projects/:pid/plan/modules/:module/preview', async c => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  return c.json(await manage.modulePreview(ctx, c.req.param('module')));
});
blueprintRoutes.post('/projects/:pid/plan/modules/:module/apply', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  const r = await manage.applyModule(ctx, c.req.param('module'), await parseJson(c, planModuleApplyInput));
  return c.json(r.body, r.status);
});
blueprintRoutes.post('/projects/:pid/plan/modules/:module/publish', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  const r = await manage.publish(ctx, c.req.param('module'), await parseJson(c, planModulePublishInput));
  return c.json(r.body, r.status);
});
blueprintRoutes.get('/workspaces/:wid/plan-modules', async c => {
  await requireWorkspace(requireUser(c), c.req.param('wid'));
  return c.json({ items: await manage.library(c.req.param('wid')) });
});
blueprintRoutes.post('/projects/:pid/plan/modules/:module/withdraw', async c => {
  const ctx = await projectCtx(c, c.req.param('pid')); await manage.lead(ctx);
  const r = await manage.withdraw(ctx, c.req.param('module'), await parseJson(c, planModulePublishInput));
  return c.json(r.body, r.status);
});

blueprintRoutes.get('/projects/:pid/plan', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role === 'guest') throw notFound();
  const row = await projects.getProject((await import('../../platform/db/index.js')).db, ctx.projectId);
  // ADR 0121: Einrichtungsschritte nur für die Leitung (Formular-/Regelnamen, Rollenbesetzung)
  return c.json({ ...service.projectPlan(row!), ...(ctx.role === 'lead' ? { setup: await service.setupSteps(row!) } : {}) });
});

blueprintRoutes.get('/projects/:pid/anchors/:key/preview', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw notFound();
  const raw = c.req.query('date');
  const date = raw ? daySchema.parse(raw) : null;
  return c.json(await service.previewAnchor(ctx, c.req.param('key'), date));
});

blueprintRoutes.put('/projects/:pid/anchors/:key', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Stichtage ändert die Projektleitung.');
  const r = await service.setAnchor(ctx, c.req.param('key'), await parseJson(c, setAnchorInput));
  return c.json(r.body, r.status);
});

blueprintRoutes.put('/projects/:pid/roles/:key', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Rollen besetzt die Projektleitung.');
  const r = await service.setRole(ctx, c.req.param('key'), await parseJson(c, setRoleInput));
  return c.json(r.body, r.status);
});

blueprintRoutes.post('/projects/:pid/modules/:key', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Bausteine ergänzt die Projektleitung.');
  const r = await service.addModule(ctx, c.req.param('key'), (await parseJson(c, addModuleInput)).opId);
  return c.json(r.body, r.status);
});

/** Nachprüfung 0.111 F03: fehlende Werkzeuge installierter Bausteine zuschalten */
blueprintRoutes.post('/projects/:pid/plan/tools', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  if (ctx.role !== 'lead') throw forbidden('Werkzeuge schaltet die Projektleitung zu.');
  const r = await service.repairTools(ctx, (await parseJson(c, addModuleInput)).opId);
  return c.json(r.body, r.status);
});
