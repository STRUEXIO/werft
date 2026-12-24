import { Hono } from 'hono';
import { createLinkRoleInput, deleteLinkRoleInput, LINK_KINDS, setLinkInput, updateLinkRoleInput, type LinkKind } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, forbidden, notFound, parseJson } from '../../app/errors.js';
import { seesIntake, seesData } from '../access/service.js';
import { seesPeople } from '../people/service.js';
import { db } from '../../platform/db/index.js';
import { projectCtx } from '../tasks/routes.js';
import * as service from './service.js';
import * as roles from './roles.js';

/** Audit F10: eine gemeinsame Aktion „Verknüpfen“ für Aufgaben, Seiten, Dateien und Themen */
export const linkRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

linkRoutes.get('/projects/:pid/links', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const kind = c.req.query('kind') as LinkKind;
  const id = c.req.query('id') ?? '';
  if (!(LINK_KINDS as readonly string[]).includes(kind) || !uuid.test(id)) throw badRequest('Bitte Art und ID angeben.');
  // ADR 0117: Personendaten nur mit Freischaltung; Kontakt/Einsatz/Budget selbst nur für Berechtigte
  const people = await seesPeople(db, ctx);
  if ((kind === 'contact' && !people) || ((kind === 'shift' && !seesData(ctx.access, 'resources')) || (kind === 'budget' && !seesData(ctx.access, 'budget')))) throw notFound();
  // W-A06 (ADR 0167): Verweise nur zu einem Inhalt, den die Person selbst sieht – sonst 404 wie unbekannt
  await service.checkRef(db as never, { ...ctx, role: ctx.role }, { kind, id });
  const items = await service.linkedItems(db, ctx.projectId, { kind, id }, ctx.access, people);
  // ADR 0135: offene Rollen (z. B. aus einer Vorlage) am Anlass – nur mit Personendaten-Recht
  const openRoles = people && kind !== 'contact' ? await roles.openRoles(db, ctx.projectId, id) : [];
  return c.json({ items, openRoles });
});

linkRoutes.put('/projects/:pid/links', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  // Gäste verknüpfen nicht (Schreibwege für Gäste nur über die Freigabeliste)
  if (ctx.role === 'guest') throw forbidden();
  const r = await service.setLink(ctx, await parseJson(c, setLinkInput));
  return c.json(r.body, r.status);
});

/** ADR 0135: Kontextrollen an Personenbeziehungen */
linkRoutes.post('/projects/:pid/link-roles', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await roles.createRole(ctx, await parseJson(c, createLinkRoleInput));
  return c.json(r.body, r.status);
});
linkRoutes.patch('/projects/:pid/link-roles/:id', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await roles.updateRole(ctx, c.req.param('id'), await parseJson(c, updateLinkRoleInput));
  return c.json(r.body, r.status);
});
linkRoutes.delete('/projects/:pid/link-roles/:id', async (c) => {
  const ctx = await projectCtx(c, c.req.param('pid'));
  const r = await roles.deleteRole(ctx, c.req.param('id'), (await parseJson(c, deleteLinkRoleInput)).opId);
  return c.json(r.body, r.status);
});
