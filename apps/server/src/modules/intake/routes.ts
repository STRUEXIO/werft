import { Hono, type Context } from 'hono';
import { moveIntakeAreaInput, createFormInput, deleteFormInput, createIntakeInput, INTAKE_STATES, intakeMessageInput, intakeRelationInput, intakeToTaskInput, intakeToTasksInput, submitFormInput, addStatusMessageInput, updateFormInput, updateIntakeInput, type IntakeState } from '@werft/contracts';
import { type AppEnv } from '../../app/context.js';
import { badRequest, forbidden, notFound, parseJson, requestLanguage, unprocessable } from '../../app/errors.js';
import { draftReply, extractFromIntake, triageIntake } from '../ai/intake.js';
import { evaluateForm } from '../ai/formEval.js';
import { db, schema } from '../../platform/db/index.js';
import { clientIp, hit } from '../../platform/ratelimit.js';
import { eq } from 'drizzle-orm';
import { projectCtx } from '../tasks/routes.js';
import * as forms from './forms.js';
import * as mail from './mail.js';
import * as files from '../../platform/files.js';
import { FORM_UPLOAD_MAX_BYTES, intakeRetentionInput, setChannelInput, aiReplyInput, aiFormEvalInput } from '@werft/contracts';
import * as service from './service.js';
import { audit } from '../../platform/audit.js';

/** Projekteingang (ADR 0064) – Leitung und Mitglieder mit „Bearbeiten“; Formulare verwaltet die Leitung */
export const intakeRoutes = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function intakeCtx(c: Context<AppEnv>, projectId: string) {
  const ctx = await projectCtx(c, projectId);
  service.requireIntake(ctx);
  return ctx as service.IntakeCtx & typeof ctx;
}

/** Über die ID eines Vorgangs: Projekt ermitteln, dann wie oben (fremd/verborgen = 404) */
async function byItem(c: Context<AppEnv>) {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.intakeItem.projectId }).from(schema.intakeItem).where(eq(schema.intakeItem.id, id));
  if (!row) throw notFound();
  return { ctx: await intakeCtx(c, row.projectId), id };
}

/** ADR 0090: Aufbewahrung abgeschlossener Vorgänge */
intakeRoutes.get('/projects/:pid/intake/retention', async (c) => c.json(await service.retentionInfo(await intakeCtx(c, c.req.param('pid')))));
intakeRoutes.put('/projects/:pid/intake/retention', async (c) => {
  const r = await service.setRetention(await intakeCtx(c, c.req.param('pid')), await parseJson(c, intakeRetentionInput));
  return c.json(r.body, r.status);
});

intakeRoutes.get('/projects/:pid/intake', async (c) => {
  const ctx = await intakeCtx(c, c.req.param('pid'));
  const state = c.req.query('state');
  if (state && !(INTAKE_STATES as readonly string[]).includes(state)) throw badRequest('Unbekannter Zustand.');
  return c.json(await service.list(ctx, { state: state as IntakeState | undefined, cursor: c.req.query('cursor') }));
});

intakeRoutes.post('/projects/:pid/intake', async (c) => {
  const ctx = await intakeCtx(c, c.req.param('pid'));
  const r = await service.create(ctx, await parseJson(c, createIntakeInput));
  return c.json(r.body, r.status);
});

intakeRoutes.get('/intake/:id', async (c) => {
  const { ctx, id } = await byItem(c);
  return c.json(await service.detail(ctx, id));
});

intakeRoutes.patch('/intake/:id', async (c) => {
  const { ctx, id } = await byItem(c);
  const r = await service.update(ctx, id, await parseJson(c, updateIntakeInput));
  return c.json(r.body, r.status);
});

/** ADR 0310: AI suggestion for sorting – a preview, changes nothing */
intakeRoutes.post('/intake/:id/ai/triage', async (c) => {
  const { ctx, id } = await byItem(c);
  return c.json(await triageIntake(ctx, id, requestLanguage(c)));
});

/** ADR 0329: draft of a reply to the sender (never sent by the AI) */
intakeRoutes.post('/intake/:id/ai/reply', async (c) => {
  const { ctx, id } = await byItem(c);
  return c.json(await draftReply(ctx, id, await parseJson(c, aiReplyInput), requestLanguage(c)));
});

/** ADR 0315: task suggestions from the item's incoming messages (preview only) */
intakeRoutes.post('/intake/:id/ai/extract', async (c) => {
  const { ctx, id } = await byItem(c);
  return c.json(await extractFromIntake(ctx, id, requestLanguage(c)));
});

intakeRoutes.post('/intake/:id/tasks/batch', async (c) => {
  const { ctx, id } = await byItem(c);
  const r = await service.toTasks(ctx, id, await parseJson(c, intakeToTasksInput));
  return c.json(r.body, r.status);
});

intakeRoutes.post('/intake/:id/messages', async (c) => {
  const { ctx, id } = await byItem(c);
  const r = await service.addMessage(ctx, id, await parseJson(c, intakeMessageInput));
  return c.json(r.body, r.status);
});

intakeRoutes.post('/intake/:id/tasks', async (c) => {
  const { ctx, id } = await byItem(c);
  const r = await service.toTask(ctx, id, await parseJson(c, intakeToTaskInput));
  return c.json(r.body, r.status);
});

intakeRoutes.put('/intake/:id/relations', async (c) => {
  const { ctx, id } = await byItem(c);
  const r = await service.setRelation(ctx, id, await parseJson(c, intakeRelationInput));
  return c.json(r.body, r.status);
});

/** ADR 0065: Anhang einer eingehenden Mail – nur Berechtigte des Vorgangs, immer als Download mit `nosniff` */
intakeRoutes.get('/intake-attachments/:id', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [a] = await db.select().from(schema.intakeAttachment).where(eq(schema.intakeAttachment.id, id));
  if (!a) throw notFound();
  const ctx = await intakeCtx(c, a.projectId);
  if (!(await service.itemDto(db, ctx, a.itemId))) throw notFound();
  const { stream, size } = await files.open(a.storageKey).catch(() => {
    throw notFound('Die Datei fehlt im Speicher.');
  });
  return new Response(stream, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, no-store',
    },
  });
});

/* ---------- Mail-Eingang (G04, Leitung) ---------- */

intakeRoutes.get('/projects/:pid/intake/channel', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  return c.json(await mail.channelOf(ctx.projectId));
});

intakeRoutes.put('/projects/:pid/intake/channel', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  const r = await mail.setChannel(ctx, await parseJson(c, setChannelInput));
  return c.json(r.body, r.status);
});

/* ---------- Formulare: Verwaltung (Leitung) ---------- */

async function leadCtx(c: Context<AppEnv>, projectId: string) {
  const ctx = await intakeCtx(c, projectId);
  if (ctx.role !== 'lead') throw forbidden('Formulare verwaltet die Projektleitung.');
  return ctx;
}

intakeRoutes.get('/projects/:pid/forms', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  return c.json({ items: await forms.listForms(ctx.projectId) });
});

intakeRoutes.post('/projects/:pid/forms', async (c) => {
  const ctx = await leadCtx(c, c.req.param('pid'));
  const r = await forms.createForm(ctx, await parseJson(c, createFormInput));
  return c.json(r.body, r.status);
});

/** 0.297 (ADR 0304): submissions as CSV (project lead, audited without content) */
/** ADR 0329: evaluation of the submissions (lead) */
intakeRoutes.post('/forms/:id/ai/evaluate', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.intakeForm.projectId }).from(schema.intakeForm).where(eq(schema.intakeForm.id, id));
  if (!row) throw notFound();
  const ctx = await leadCtx(c, row.projectId);
  return c.json(await evaluateForm(ctx, id, await parseJson(c, aiFormEvalInput), requestLanguage(c)));
});

intakeRoutes.get('/forms/:id/export.csv', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.intakeForm.projectId }).from(schema.intakeForm).where(eq(schema.intakeForm.id, id));
  if (!row) throw notFound();
  const ctx = await leadCtx(c, row.projectId);
  const out = await forms.exportCsv(ctx, id);
  await audit(db, { action: 'export.form', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, target: id, detail: { format: 'csv', rows: out.rows } });
  return c.body(out.body, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${out.name}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
});

/** 0.310: the same as an Excel file */
intakeRoutes.get('/forms/:id/export.xlsx', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.intakeForm.projectId }).from(schema.intakeForm).where(eq(schema.intakeForm.id, id));
  if (!row) throw notFound();
  const ctx = await leadCtx(c, row.projectId);
  const out = await forms.exportXlsx(ctx, id);
  await audit(db, { action: 'export.form', actorId: ctx.actor.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, target: id, detail: { format: 'xlsx', rows: out.rows } });
  return new Response(new Uint8Array(out.body), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
});

intakeRoutes.patch('/forms/:id', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.intakeForm.projectId }).from(schema.intakeForm).where(eq(schema.intakeForm.id, id));
  if (!row) throw notFound();
  const ctx = await leadCtx(c, row.projectId);
  const r = await forms.updateForm(ctx, id, await parseJson(c, updateFormInput));
  return c.json(r.body, r.status);
});

intakeRoutes.delete('/forms/:id', async (c) => {
  const id = c.req.param('id') ?? '';
  if (!uuid.test(id)) throw notFound();
  const [row] = await db.select({ projectId: schema.intakeForm.projectId }).from(schema.intakeForm).where(eq(schema.intakeForm.id, id));
  if (!row) throw notFound();
  const ctx = await leadCtx(c, row.projectId);
  const r = await forms.deleteForm(ctx, id, await parseJson(c, deleteFormInput));
  return c.json(r.body, r.status);
});

/* ---------- Öffentlich: Formular ausfüllen (ohne Anmeldung) ---------- */

export const intakePublic = new Hono<AppEnv>();

intakePublic.get('/f/:token', async (c) => {
  await hit(`form-read:${clientIp(c)}`, 120, 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await forms.publicForm(c.req.param('token')));
});

/** ADR 0073: Datei vor dem Absenden hochladen (Rohdaten, Name im Kopf `x-file-name`) – eng begrenzt */
intakePublic.post('/f/:token/files', async (c) => {
  await hit(`form-upload:${clientIp(c)}`, 20, 10 * 60_000);
  await hit(`form-upload:${c.req.param('token')}`, 300, 60 * 60_000);
  c.header('Cache-Control', 'no-store');
  const submissionId = c.req.query('submission') ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(submissionId)) throw badRequest('Einreichung fehlt.');
  if (c.req.header('x-werft-upload') !== '1') throw badRequest('Ungültiger Upload.');
  const name = decodeURIComponent(c.req.header('x-file-name') ?? '');
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > FORM_UPLOAD_MAX_BYTES) throw unprocessable(`Die Datei ist größer als ${FORM_UPLOAD_MAX_BYTES / 1024 / 1024} MB.`);
  const data = new Uint8Array(await c.req.arrayBuffer());
  return c.json(await forms.uploadFile(c.req.param('token'), submissionId, name, data), 201);
});

/** ADR 0317: computing task for forms with the extra protection – generous limit (it is fetched once per page) */
intakePublic.get('/f/:token/challenge', async (c) => {
  await hit(`form-challenge:${clientIp(c)}`, 60, 10 * 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await forms.formChallenge(c.req.param('token')));
});

intakePublic.post('/f/:token', async (c) => {
  // Begrenzung je Absender und je Formular – schützt vor Fluten, ohne normale Nutzung zu stören
  await hit(`form-send:${clientIp(c)}`, 10, 10 * 60_000);
  await hit(`form-send:${c.req.param('token')}`, 200, 60 * 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await forms.submit(c.req.param('token'), await parseJson(c, submitFormInput)), 201);
});

/* ---------- 0.99 (ADR 0099): Bestätigen und Statusseite (ohne Anmeldung, eng begrenzt) ---------- */

intakePublic.post('/f/confirm/:link', async (c) => {
  await hit(`form-confirm:${clientIp(c)}`, 20, 10 * 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await forms.confirmPending(c.req.param('link')));
});

intakePublic.get('/status/:token', async (c) => {
  await hit(`status-read:${clientIp(c)}`, 120, 60_000);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.json(await forms.publicStatus(c.req.param('token')));
});

intakePublic.post('/status/:token', async (c) => {
  await hit(`status-add:${clientIp(c)}`, 10, 10 * 60_000);
  await hit(`status-add:${c.req.param('token')}`, 20, 60 * 60_000);
  c.header('Cache-Control', 'no-store');
  return c.json(await forms.addFromStatus(c.req.param('token'), await parseJson(c, addStatusMessageInput)), 201);
});

intakeRoutes.post('/intake/:id/area-move', async c => {
  const { ctx, id } = await byItem(c);
  if (ctx.role === 'guest') throw forbidden('Das ist für deinen Zugang nicht freigegeben.');
  if (!(await service.itemDto(db, ctx, id))) throw notFound();
  const r = await service.moveArea(ctx, id, await parseJson(c, moveIntakeAreaInput));
  return c.json(r.body, r.status);
});
