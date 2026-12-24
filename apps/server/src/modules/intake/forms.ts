import { createChallenge, verifySolution } from '../../platform/altcha.js';
import { xlsx } from '../../platform/xlsx.js';
import { publicBrand } from '../administration/publicBrand.js';
import * as uploadsSvc from './uploads.js';
import { signal } from '../automations/signal.js';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { FormAnswer, FormField, FormReceiptDto, IntakeFormDto, PublicFormDto, PublicStatusDto } from '@werft/contracts';
import { shownFieldKeys } from '@werft/domain';
import { config } from '../../app/config.js';
import { AppError, idTaken, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { enqueueMail } from '../../platform/mail.js';
import { runOperation } from '../../platform/ops.js';
import { areaOf, ctxSees, intakeCondition } from '../access/service.js';
import { getProject, projectSettings } from '../projects/repository.js';
import { notify } from '../notifications/service.js';
import { intakeLeads, newReceipt, type IntakeCtx } from './service.js';
import { itemOfStatus, statusToken } from './status.js';

/**
 * Forms (G03, ADR 0064): an adapter of the project input, public only via a random token – no project, area or
 * recipient IDs from the input. A submission becomes an operation (source “form”) with original responses and
 * form form in the delivery receipt; it does not grant project access.
 */

const { intakeForm, intakeItem, intakeMessage, intakeReceipt, formPending, formChallengeUsed } = schema;
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });
const newToken = () => randomBytes(18).toString('base64url');

function toDto(f: typeof intakeForm.$inferSelect, submissions: number): IntakeFormDto {
  return {
    id: f.id,
    projectId: f.projectId,
    areaId: f.areaId,
    title: f.title,
    intro: f.intro,
    fields: f.fields as FormField[],
    confirm: f.confirm,
    state: f.state,
    token: f.token,
    verifyEmail: f.verifyEmail,
    limit: f.submissionLimit,
    limitText: f.limitText,
    waitlist: f.waitlist,
    challenge: f.challenge,
    embedOrigins: f.embedOrigins,
    version: f.version,
    updatedAt: f.updatedAt.toISOString(),
    submissions,
  };
}

const submissionsOf = sql<number>`(select count(*)::int from ${intakeItem} i where i.form_id = "intake_form"."id")`;

export async function listForms(projectId: string): Promise<IntakeFormDto[]> {
  const rows = await db.select({ f: intakeForm, n: submissionsOf }).from(intakeForm).where(eq(intakeForm.projectId, projectId)).orderBy(asc(intakeForm.createdAt), asc(intakeForm.id));
  return rows.map((r) => toDto(r.f, r.n));
}

async function formDto(q: Tx | typeof db, id: string) {
  const [r] = await q.select({ f: intakeForm, n: submissionsOf }).from(intakeForm).where(eq(intakeForm.id, id));
  return r ? toDto(r.f, r.n) : null;
}

async function checkArea(tx: Tx, ctx: IntakeCtx, areaId: string | null | undefined) {
  if (!areaId) return null;
  const at = await areaOf(tx, 'area', areaId);
  if (!at || at.projectId !== ctx.projectId || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { areaId: ['unbekannt'] });
  return areaId;
}

const emitForm = (tx: Tx, ctx: IntakeCtx, opId: string, f: { id: string; areaId: string | null }) =>
  emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'intake.form.changed', actorId: ctx.actor.id, opId, entityId: f.id, payload: { id: f.id }, area: f.areaId });

/** ADR 0099: Confirming requires an always visible mandatory field "Email" with the meaning sender-mail */
function checkVerify(fields: FormField[], on: boolean) {
  if (!on) return;
  const e = fields.find((x) => x.role === 'email');
  if (!e || e.kind !== 'email' || !e.required || e.showIf) throw unprocessable('Zum Bestätigen braucht das Formular ein Pflichtfeld „E-Mail-Adresse“ (Bedeutung: E-Mail des Absenders), das immer sichtbar ist.', { verifyEmail: ['E-Mail-Feld fehlt'] });
}

/** New form – always as a draft (nothing is public before the line opens it) */
export async function createForm(ctx: IntakeCtx, input: { opId: string; id: string; title: string; intro: string; fields: FormField[]; confirm: string; areaId?: string | null; verifyEmail?: boolean; limit?: number | null; limitText?: string; waitlist?: boolean; challenge?: boolean; embedOrigins?: string[] }) {
  checkVerify(input.fields, !!input.verifyEmail);
  const { opId, ...request } = input;
  return runOperation<IntakeFormDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.form.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const areaId = await checkArea(tx, ctx, input.areaId);
    const [dup] = await tx.select({ id: intakeForm.id }).from(intakeForm).where(eq(intakeForm.id, input.id));
    if (dup) throw idTaken();
    await tx.insert(intakeForm).values({ id: input.id, workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, title: input.title, intro: input.intro, fields: input.fields, confirm: input.confirm, verifyEmail: !!input.verifyEmail, submissionLimit: input.limit ?? null, limitText: input.limitText ?? '', waitlist: !!input.waitlist, challenge: !!input.challenge, embedOrigins: input.embedOrigins ?? [], token: newToken(), createdBy: ctx.actor.id });
    await emitForm(tx, ctx, opId, { id: input.id, areaId });
    return (await formDto(tx, input.id))!;
  });
}

export async function updateForm(
  ctx: IntakeCtx,
  id: string,
  input: { opId: string; expectedVersion: number; patch: Partial<{ title: string; intro: string; fields: FormField[]; confirm: string; state: 'draft' | 'open' | 'paused'; areaId: string | null; verifyEmail: boolean; limit: number | null; limitText: string; waitlist: boolean; challenge: boolean; embedOrigins: string[] }> },
) {
  const { opId, ...request } = input;
  return runOperation<IntakeFormDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'intake.form.update', request: { id, ...request } }, 200, async (tx) => {
    const [f] = await tx.select().from(intakeForm).where(and(eq(intakeForm.id, id), eq(intakeForm.projectId, ctx.projectId))).for('update');
    if (!f) throw notFound('Dieses Formular gibt es nicht mehr.');
    if (f.version !== input.expectedVersion) throw versionConflict(await formDto(tx, id));
    const p = input.patch;
    const areaId = p.areaId !== undefined ? await checkArea(tx, ctx, p.areaId) : f.areaId;
    checkVerify(p.fields ?? (f.fields as FormField[]), p.verifyEmail ?? f.verifyEmail);
    if (p.state === 'open') {
      const project = await getProject(tx, ctx.projectId);
      if (project && projectSettings(project).template) throw unprocessable('In einer Vorlage bleiben Formulare Entwürfe – im daraus angelegten Projekt öffnen.');
    }
    await tx
      .update(intakeForm)
      .set({
        ...(p.title !== undefined ? { title: p.title } : {}),
        ...(p.intro !== undefined ? { intro: p.intro } : {}),
        ...(p.fields !== undefined ? { fields: p.fields } : {}),
        ...(p.confirm !== undefined ? { confirm: p.confirm } : {}),
        ...(p.state !== undefined ? { state: p.state } : {}),
        ...(p.verifyEmail !== undefined ? { verifyEmail: p.verifyEmail } : {}),
        ...(p.limit !== undefined ? { submissionLimit: p.limit } : {}),
        ...(p.limitText !== undefined ? { limitText: p.limitText } : {}),
        ...(p.waitlist !== undefined ? { waitlist: p.waitlist } : {}),
        ...(p.challenge !== undefined ? { challenge: p.challenge } : {}),
        ...(p.embedOrigins !== undefined ? { embedOrigins: p.embedOrigins } : {}),
        areaId,
        updatedAt: new Date(),
        version: f.version + 1,
      })
      .where(eq(intakeForm.id, id));
    await emitForm(tx, ctx, opId, { id, areaId });
    return (await formDto(tx, id))!;
  });
}

/**
 * ADR 0252: Delete form (only line). All processes received remain in the form (they carry their own answers;
 * “from form...” is then omitted). The public address is immediately invalid; uploads (including files) not yet
 * sent and unconfirmed submissions expire with the form.
 */
export async function deleteForm(ctx: IntakeCtx, id: string, input: { opId: string; expectedVersion: number }) {
  const removed: string[] = [];
  const r = await runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'intake.form.delete', request: { id, expectedVersion: input.expectedVersion } }, 200, async (tx) => {
    const [f] = await tx.select().from(intakeForm).where(and(eq(intakeForm.id, id), eq(intakeForm.projectId, ctx.projectId))).for('update');
    if (!f) throw notFound('Dieses Formular gibt es nicht mehr.');
    if (f.version !== input.expectedVersion) throw versionConflict(await formDto(tx, id));
    const open = await tx.select({ key: schema.intakeUpload.storageKey }).from(schema.intakeUpload).where(and(eq(schema.intakeUpload.formId, id), isNull(schema.intakeUpload.usedAt)));
    removed.push(...open.map((u) => u.key));
    // Uploads used belong to attachments of the process – only the link to the form is omitted
    await tx.delete(intakeForm).where(eq(intakeForm.id, id));
    await emitForm(tx, ctx, input.opId, { id, areaId: f.areaId });
    return { id };
  });
  for (const key of removed) await uploadsSvc.removeFile(key).catch(() => {});
  return r;
}

/** Public form: only open, project active, no template, no emergency block – otherwise as unknown */
async function openForm(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound();
  const [f] = await db.select().from(intakeForm).where(eq(intakeForm.token, token));
  if (!f) throw notFound();
  const p = await getProject(db, f.projectId);
  if (!p || p.archivedAt) throw notFound();
  const s = projectSettings(p);
  if (f.state !== 'open' || s.template || p.settings?.externalLock) throw new AppError(410, 'not_found', 'Dieses Formular nimmt gerade keine Einreichungen an.');
  return f;
}

/** 0.296 (ADR 0303): submissions counted against the quota – every intake item from this form (spam included, like the counter); 0.311: not the waiting list */
async function usedOf(q: Tx | typeof db, formId: string) {
  const [r] = await q.select({ n: sql<number>`count(*)::int` }).from(intakeItem).where(and(eq(intakeItem.formId, formId), eq(intakeItem.waitlisted, false)));
  return r?.n ?? 0;
}

const fullError = (f: FormRow) => new AppError(410, 'form_full', f.limitText || 'Alle Plätze sind vergeben – dieses Formular nimmt keine Einreichungen mehr an.');

/**
 * Quota reached? Checked on opening and again under the form lock right before a new item is created.
 * 0.311: with a waiting list a full form still accepts – `wait` says the submission goes onto the list.
 */
async function checkQuota(q: Tx | typeof db, f: FormRow): Promise<{ left: number | null; wait: boolean }> {
  if (f.submissionLimit === null) return { left: null, wait: false };
  const left = f.submissionLimit - (await usedOf(q, f.id));
  if (left <= 0 && !f.waitlist) throw fullError(f);
  return { left: Math.max(0, left), wait: left <= 0 };
}

/** 0.311: position on the waiting list (1 = next to move up) */
async function waitPosition(q: Tx | typeof db, formId: string, itemId: string) {
  const [r] = await q.execute<{ n: number }>(sql`select count(*)::int as n from intake_item w, intake_item me where me.id = ${itemId} and w.form_id = ${formId} and w.waitlisted and (w.received_at, w.id) <= (me.received_at, me.id)`);
  return Number(r?.n ?? 1) || 1;
}

/** ADR 0073: accept file for a submission not yet sent */
export async function uploadFile(token: string, submissionId: string, name: string, data: Uint8Array) {
  const f = await openForm(token);
  await checkQuota(db, f);
  const p = (await getProject(db, f.projectId))!;
  return uploadsSvc.accept({ id: f.id, projectId: f.projectId, fields: f.fields as FormField[] }, p.workspaceId, submissionId, name, data);
}

export async function publicForm(token: string): Promise<PublicFormDto> {
  const f = await openForm(token);
  const q = await checkQuota(db, f);
  return { title: f.title, intro: f.intro, fields: f.fields as FormField[], instanceName: config.instanceName, brand: await publicBrand(f.projectId), ...(q.left !== null ? { left: q.left } : {}), ...(q.wait ? { waitlist: true } : {}), ...(f.challenge ? { challenge: true } : {}) };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NUMBER = /^-?\d{1,12}([.,]\d{1,6})?$/;

/** Check responses against the fields; unknown keys are removed */
export function cleanAnswers(fields: FormField[], answers: Record<string, FormAnswer>) {
  const out: Record<string, FormAnswer> = {};
  const errors: Record<string, string[]> = {};
  // ADR 0092: Visibility from the cleaned answers of the previous fields – Never request hidden, never save
  const shown: FormField[] = [];
  for (const f of fields) {
    if (!shownFieldKeys([...shown, f], out).has(f.key)) continue;
    shown.push(f);
    // ADR 0303: sections carry no answer
    if (f.kind === 'section') continue;
    const raw = answers[f.key];
    if (f.kind === 'consent') {
      // always required, whatever `required` says
      if (!(raw === true || raw === 'true')) errors[f.key] = ['Bitte stimme zu, um fortzufahren.'];
      else out[f.key] = true;
      continue;
    }
    if (f.kind === 'check') {
      const v = raw === true || raw === 'true';
      if (f.required && !v) errors[f.key] = ['Bitte bestätigen.'];
      out[f.key] = v;
      continue;
    }
    if (f.kind === 'multi') {
      // ADR 0099: only known options, in form order, without double
      const picked = Array.isArray(raw) ? raw.map((x) => x.trim()) : typeof raw === 'string' && raw.trim() ? [raw.trim()] : [];
      if (picked.some((x) => !(f.options ?? []).includes(x))) errors[f.key] = ['Bitte nur aus den Möglichkeiten wählen.'];
      else if (!picked.length) {
        if (f.required) errors[f.key] = ['Bitte mindestens eine Möglichkeit wählen.'];
      } else out[f.key] = (f.options ?? []).filter((o) => picked.includes(o));
      continue;
    }
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) {
      if (f.required) errors[f.key] = ['Bitte ausfüllen.'];
      continue;
    }
    if (f.kind === 'file') {
      // ADR 0073: IDs of pre-uploaded files – checked when sending (`uploads.resolve`)
      if (v.length > 400) errors[f.key] = ['Zu viele Dateien.'];
      else out[f.key] = v;
      continue;
    }
    if (f.kind === 'number') {
      const n = NUMBER.test(v) ? Number(v.replace(',', '.')) : NaN;
      if (!Number.isFinite(n)) errors[f.key] = ['Bitte eine Zahl angeben.'];
      else if (f.min !== undefined && n < f.min) errors[f.key] = [`Bitte mindestens ${String(f.min).replace('.', ',')} angeben.`];
      else if (f.max !== undefined && n > f.max) errors[f.key] = [`Bitte höchstens ${String(f.max).replace('.', ',')} angeben.`];
      else out[f.key] = String(n);
      continue;
    }
    const max = f.kind === 'long' ? 10_000 : 500;
    if (v.length > max) errors[f.key] = ['Zu lang.'];
    else if (f.kind === 'email' && !EMAIL.test(v)) errors[f.key] = ['Bitte eine gültige E-Mail-Adresse angeben.'];
    else if (f.kind === 'date' && !DAY.test(v)) errors[f.key] = ['Bitte ein Datum angeben.'];
    else if (f.kind === 'choice' && !(f.options ?? []).includes(v)) errors[f.key] = ['Bitte eine der Möglichkeiten wählen.'];
    else out[f.key] = f.kind === 'email' ? v.toLowerCase() : v;
  }
  return { out, errors, shown };
}

/** Submission as a readable text (original remains additionally in the delivery receipt) */
function asText(fields: FormField[], answers: Record<string, FormAnswer>, fileNames: Record<string, string[]> = {}) {
  const show = (f: FormField, v: FormAnswer) => (f.kind === 'check' || f.kind === 'consent' ? (v ? 'ja' : 'nein') : f.kind === 'file' ? (fileNames[f.key] ?? []).join(', ') : f.kind === 'number' ? String(v).replace('.', ',') : Array.isArray(v) ? v.join(', ') : v);
  return fields
    .filter((f) => f.kind !== 'section' && answers[f.key] !== undefined && answers[f.key] !== '')
    .map((f) => `${f.label}${/[?:!]$/.test(f.label) ? '' : ':'} ${show(f, answers[f.key]!)}`)
    .join('\n\n');
}

/* ---------- 0.99 (ADR 0099): status access ---------- */

type FormRow = typeof intakeForm.$inferSelect;
type Known = { receipt: string; id: string };
type Uploads = Record<string, { id: string; name: string; mime: string; size: number; sha256: string; storageKey: string }[]>;

/** Checking, resolving files, recognizing duplicates – together for direct acceptance and confirmation */
async function prepare(tx: Tx, f: FormRow, allFields: FormField[], submissionId: string, answers: Record<string, FormAnswer>) {
  const { out, errors, shown: fields } = cleanAnswers(allFields, answers);
  if (Object.keys(errors).length) throw unprocessable('Bitte prüfe die markierten Angaben.', errors);
  // ADR 0073: Check files of this submission; for duplicate recognition, the content (checksum) counts, not the ID
  const uploads: Uploads = {};
  const fileErrors: Record<string, string[]> = {};
  for (const x of fields.filter((y) => y.kind === 'file')) {
    const r = await uploadsSvc.resolve(tx, f.id, submissionId, typeof out[x.key] === 'string' ? (out[x.key] as string) : '');
    if ('error' in r) fileErrors[x.key] = [r.error!];
    else if (x.required && !r.rows.length) fileErrors[x.key] = ['Bitte eine Datei hochladen.'];
    else uploads[x.key] = r.rows;
  }
  const known = async (keys: string[]) =>
    (
      await tx
        .select({ receipt: intakeItem.receipt, id: intakeItem.id })
        .from(intakeReceipt)
        .innerJoin(intakeItem, eq(intakeItem.id, intakeReceipt.itemId))
        .where(and(eq(intakeReceipt.projectId, f.projectId), eq(intakeReceipt.source, 'form'), inArray(intakeReceipt.externalId, keys)))
        .limit(1)
    )[0];
  if (Object.keys(fileErrors).length) {
    // Repeat of the same submission (files already used) provides the known receipt
    const again = await known([`s:${submissionId}`]);
    if (again) return { known: again as Known } as const;
    throw unprocessable('Bitte prüfe die markierten Angaben.', fileErrors);
  }
  const day = new Date().toISOString().slice(0, 10);
  const hashValue = (x: FormField) => (x.kind === 'file' ? (uploads[x.key] ?? []).map((u) => u.sha256).sort() : (out[x.key] ?? null));
  const hash = createHash('sha256').update(JSON.stringify([f.id, f.version, day, fields.map((x) => [x.key, hashValue(x)])])).digest('hex').slice(0, 40);
  const hit = await known([`s:${submissionId}`, `h:${hash}`]);
  if (hit) return { known: hit as Known } as const;
  const role = (r: 'subject' | 'name' | 'email') => {
    const k = fields.find((x) => x.role === r)?.key;
    const v = k ? out[k] : undefined;
    return typeof v === 'string' && v ? v : null;
  };
  return { known: null, fields, allFields, out, uploads, hash, role } as const;
}

/** Create a process from a verified submission (form blocked) */
async function accept(tx: Tx, f: FormRow, prep: Extract<Awaited<ReturnType<typeof prepare>>, { known: null }>, submissionId: string, formVersion: number) {
  // ADR 0303: the form row is locked by the caller – parallel submissions cannot overbook the quota
  const quota = await checkQuota(tx, f);
  const p = (await getProject(tx, f.projectId))!;
  const { fields, out, uploads, role } = prep;
  const id = crypto.randomUUID();
  const receipt = newReceipt();
  const subject = (role('subject') ?? f.title).slice(0, 300);
  await tx.insert(intakeItem).values({ id, workspaceId: p.workspaceId, projectId: f.projectId, areaId: f.areaId, source: 'form', subject, senderName: role('name'), senderEmail: role('email'), formId: f.id, receipt, waitlisted: quota.wait });
  const messageId = crypto.randomUUID();
  const names = Object.fromEntries(Object.entries(uploads).map(([k, rows]) => [k, rows.map((u) => u.name)]));
  await tx.insert(intakeMessage).values({ id: messageId, workspaceId: p.workspaceId, projectId: f.projectId, itemId: id, direction: 'in', body: asText(fields, out, names) || '(ohne Angaben)', fromName: role('name'), fromEmail: role('email') });
  const all = Object.values(uploads).flat();
  if (all.length) {
    await tx.insert(schema.intakeAttachment).values(all.map((u) => ({ id: crypto.randomUUID(), workspaceId: p.workspaceId, projectId: f.projectId, itemId: id, messageId, name: u.name, mime: u.mime, size: u.size, sha256: u.sha256, storageKey: u.storageKey })));
    await uploadsSvc.markUsed(tx, all.map((u) => u.id));
  }
  const payload = { formVersion, fields: prep.allFields, answers: out };
  await tx.insert(intakeReceipt).values([
    { workspaceId: p.workspaceId, projectId: f.projectId, source: 'form', externalId: `s:${submissionId}`, itemId: id, messageId, payload },
    { workspaceId: p.workspaceId, projectId: f.projectId, source: 'form', externalId: `h:${prep.hash}`, itemId: id, messageId },
  ]);
  await emitEvent(tx, { scope: scopeOf(f.projectId), workspaceId: p.workspaceId, type: 'intake.changed', actorId: null, opId: null, entityId: id, payload: { id }, area: f.areaId, meta: { kind: 'intake.received', title: subject, source: 'form', ...(quota.wait ? { to: 'waitlist' } : {}) } });
  await notify(tx, { workspaceId: p.workspaceId, projectId: f.projectId, taskId: null, intakeId: id, kind: 'intake', actorId: null, title: subject, excerpt: f.title, userIds: await intakeLeads(tx, f.projectId) });
  // ADR 0066: Request sorting (A01) – only after successful storage and testing
  await signal(tx, { workspaceId: p.workspaceId, projectId: f.projectId, trigger: 'intake.received', target: { kind: 'intake', id }, key: id, actorId: null });
  return { id, receipt, waitlist: quota.wait ? await waitPosition(tx, f.id, id) : undefined };
}

/** 0.311: receipt with the waiting list position (also for a repeated submission) */
async function receiptOf(q: Tx | typeof db, f: FormRow, r: { id: string; receipt: string }): Promise<FormReceiptDto> {
  const [it] = await q.select({ waitlisted: intakeItem.waitlisted }).from(intakeItem).where(eq(intakeItem.id, r.id));
  return { receipt: r.receipt, confirm: f.confirm, status: statusToken(r.id), ...(it?.waitlisted ? { waitlist: await waitPosition(q, f.id, r.id) } : {}) };
}

const PENDING_HOURS = 23;
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Acceptance of submission: same `submissionId` or the same answers on the same day result in the same receipt
 * (no second process). honey pot filled out → seemingly accepted, but nothing savedADR 0099 waiting for the
 * submission outside the receipt to click in the mailbox.
 */
export async function submit(token: string, input: { submissionId: string; answers: Record<string, FormAnswer>; website?: string; altcha?: string }): Promise<FormReceiptDto> {
  const f = await openForm(token);
  const allFields = f.fields as FormField[];
  if (input.website) return { receipt: 'ANGEN-OMMEN', confirm: f.confirm, status: null };
  // ADR 0317: solved computing task – checked here, used up only for a new submission (a retry keeps its receipt)
  const solved = f.challenge ? verifySolution(input.altcha, f.id) : null;
  if (solved && !solved.ok) throw new AppError(422, 'challenge', 'Die Sicherheitsprüfung ist abgelaufen oder fehlgeschlagen. Bitte sende das Formular noch einmal.');
  // Check in advance (without a lock) – understandable errors even without a transaction
  const { errors } = cleanAnswers(allFields, input.answers);
  if (Object.keys(errors).length) throw unprocessable('Bitte prüfe die markierten Angaben.', errors);
  return db.transaction(async (tx) => {
    // Block form: parallel submissions of the same responses run consecutively
    await tx.select({ id: intakeForm.id }).from(intakeForm).where(eq(intakeForm.id, f.id)).for('update');
    const prep = await prepare(tx, f, allFields, input.submissionId, input.answers);
    if (prep.known) return receiptOf(tx, f, prep.known);
    if (solved?.ok) {
      const used = await tx.insert(formChallengeUsed).values({ challenge: solved.challenge, expiresAt: solved.expiresAt }).onConflictDoNothing().returning({ c: formChallengeUsed.challenge });
      if (!used.length) throw new AppError(422, 'challenge', 'Die Sicherheitsprüfung ist abgelaufen oder fehlgeschlagen. Bitte sende das Formular noch einmal.');
    }
    // ADR 0303: no confirmation mail when the quota is already used up (checked again on confirming)
    await checkQuota(tx, f);
    if (f.verifyEmail) {
      const email = prep.role('email');
      if (!email) throw unprocessable('Bitte prüfe die markierten Angaben.', { [allFields.find((x) => x.role === 'email')?.key ?? 'email']: ['Bitte ausfüllen.'] });
      const [had] = await tx.select({ itemId: formPending.itemId }).from(formPending).where(eq(formPending.submissionId, input.submissionId));
      if (had) return { receipt: null, confirm: f.confirm, status: null, pending: true };
      const link = randomBytes(24).toString('base64url');
      await tx.insert(formPending).values({ submissionId: input.submissionId, workspaceId: f.workspaceId, projectId: f.projectId, formId: f.id, tokenHash: hashOf(link), email, answers: { formVersion: f.version, fields: allFields, answers: input.answers }, expiresAt: new Date(Date.now() + PENDING_HOURS * 3_600_000) });
      await enqueueMail(tx, {
        to: email,
        log: { kind: 'form-confirmation', workspaceId: f.workspaceId, projectId: f.projectId, trigger: 'system' },
        subject: `Bitte bestätige deine Einreichung: ${f.title}`,
        lines: [`Du hast über das Formular „${f.title}“ etwas eingereicht.`, `Bitte bestätige deine E-Mail-Adresse – erst dann kommt die Einreichung an. Der Link gilt ${PENDING_HOURS} Stunden.`, 'Wenn du nichts eingereicht hast, ignoriere diese Nachricht einfach.'],
        button: { label: 'Einreichung bestätigen', url: `${config.publicUrl}/f/bestaetigen/${link}` },
      });
      return { receipt: null, confirm: f.confirm, status: null, pending: true };
    }
    const r = await accept(tx, f, prep, input.submissionId, f.version);
    return receiptOf(tx, f, r);
  });
}

/** Confirmation link: accept submission (once; a second click delivers the same receipt) */
export async function confirmPending(link: string): Promise<FormReceiptDto> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(link)) throw notFound();
  const r = await confirmTx(link);
  return { ...r.receipt, brand: await publicBrand(r.projectId) };
}

async function confirmTx(link: string): Promise<{ receipt: FormReceiptDto; projectId: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(formPending).where(eq(formPending.tokenHash, hashOf(link))).for('update');
    if (!row) throw new AppError(410, 'not_found', 'Dieser Bestätigungslink ist abgelaufen oder ungültig. Bitte reiche das Formular erneut ein.');
    const [f] = await tx.select().from(intakeForm).where(eq(intakeForm.id, row.formId)).for('update');
    if (!f) throw notFound();
    if (row.itemId) {
      const [it] = await tx.select({ receipt: intakeItem.receipt }).from(intakeItem).where(eq(intakeItem.id, row.itemId));
      if (it) return { receipt: await receiptOf(tx, f, { id: row.itemId, receipt: it.receipt }), projectId: f.projectId };
    }
    if (row.expiresAt < new Date()) throw new AppError(410, 'not_found', 'Dieser Bestätigungslink ist abgelaufen oder ungültig. Bitte reiche das Formular erneut ein.');
    await openForm(f.token);
    const saved = row.answers as { formVersion: number; fields: FormField[]; answers: Record<string, FormAnswer> };
    const prep = await prepare(tx, f, saved.fields, row.submissionId, saved.answers);
    const r = prep.known ? prep.known : await accept(tx, f, prep, row.submissionId, saved.formVersion);
    await tx.update(formPending).set({ itemId: r.id }).where(eq(formPending.submissionId, row.submissionId));
    return { receipt: await receiptOf(tx, f, r), projectId: f.projectId };
  });
}

/** Clean up: unconfirmed submissions after expiration, confirmed after 7 days (only for the second click) */
export async function purgePending(now = new Date()): Promise<number> {
  const gone = await db
    .delete(formPending)
    .where(or(and(isNull(formPending.itemId), lt(formPending.expiresAt, now)), lt(formPending.createdAt, new Date(now.getTime() - 7 * 86_400_000))))
    .returning({ id: formPending.submissionId });
  return gone.length;
}

const PUBLIC_STATE: Record<string, PublicStatusDto['state']> = { new: 'received', spam: 'received', clarify: 'clarify', assigned: 'working', closed: 'closed' };

async function statusItem(token: string) {
  const id = itemOfStatus(token);
  if (!id) throw notFound();
  const [it] = await db.select().from(intakeItem).where(and(eq(intakeItem.id, id), eq(intakeItem.source, 'form')));
  // Shortened (retention) or deleted: access ends
  if (!it || it.redactedAt) throw new AppError(410, 'not_found', 'Zu dieser Einreichung gibt es keine Statusseite mehr.');
  const p = await getProject(db, it.projectId);
  if (!p || p.settings?.externalLock) throw new AppError(410, 'not_found', 'Die Statusseite ist gerade nicht erreichbar.');
  return it;
}

/** Status page: status, own details/additions and answers of the team – never internal notes, names or projects */
export async function publicStatus(token: string): Promise<PublicStatusDto> {
  const it = await statusItem(token);
  const [f] = it.formId ? await db.select({ title: intakeForm.title }).from(intakeForm).where(eq(intakeForm.id, it.formId)) : [];
  const msgs = await db
    .select({ id: intakeMessage.id, direction: intakeMessage.direction, body: intakeMessage.body, at: intakeMessage.createdAt })
    .from(intakeMessage)
    .where(and(eq(intakeMessage.itemId, it.id), inArray(intakeMessage.direction, ['in', 'out'])))
    .orderBy(asc(intakeMessage.createdAt), asc(intakeMessage.id));
  return {
    title: f?.title ?? 'Einreichung',
    subject: it.subject,
    receipt: it.receipt,
    receivedAt: it.receivedAt.toISOString(),
    state: PUBLIC_STATE[it.state] ?? 'received',
    canAdd: it.state !== 'closed' && it.state !== 'spam',
    ...(it.waitlisted && it.state !== 'closed' && it.state !== 'spam' ? { waitlisted: true } : {}),
    messages: msgs.map((m) => ({ id: m.id, from: m.direction === 'out' ? ('team' as const) : ('you' as const), body: m.body, at: m.at.toISOString() })),
    instanceName: config.instanceName,
    brand: await publicBrand(it.projectId),
  };
}

/** Adding on the status page: new message on the same process (no second work); idempotent via the ID */
export async function addFromStatus(token: string, input: { id: string; body: string }): Promise<PublicStatusDto> {
  const it0 = await statusItem(token);
  await db.transaction(async (tx) => {
    const [it] = await tx.select().from(intakeItem).where(eq(intakeItem.id, it0.id)).for('update');
    const [dup] = await tx.select({ itemId: intakeMessage.itemId }).from(intakeMessage).where(eq(intakeMessage.id, input.id));
    if (dup) {
      if (dup.itemId !== it!.id) throw idTaken();
      return;
    }
    if (it!.state === 'closed' || it!.state === 'spam') throw unprocessable('Diese Einreichung ist abgeschlossen. Bitte reiche bei Bedarf neu ein.');
    await tx.insert(intakeMessage).values({ id: input.id, workspaceId: it!.workspaceId, projectId: it!.projectId, itemId: it!.id, direction: 'in', body: input.body, fromName: it!.senderName, fromEmail: it!.senderEmail });
    await tx.update(intakeItem).set({ needsReply: true, updatedAt: new Date(), version: it!.version + 1 }).where(eq(intakeItem.id, it!.id));
    await emitEvent(tx, { scope: scopeOf(it!.projectId), workspaceId: it!.workspaceId, type: 'intake.changed', actorId: null, opId: null, entityId: it!.id, payload: { id: it!.id }, area: it!.areaId, meta: { kind: 'intake.added', title: it!.subject, source: 'form' } });
    const to = it!.assigneeId ? [it!.assigneeId] : await intakeLeads(tx, it!.projectId);
    await notify(tx, { workspaceId: it!.workspaceId, projectId: it!.projectId, taskId: null, intakeId: it!.id, kind: 'intake', actorId: null, title: it!.subject, excerpt: 'Ergänzung über die Statusseite', userIds: to });
  });
  return publicStatus(token);
}

/* ---------- 0.297 (ADR 0304): embedding and export ---------- */

/**
 * Origins allowed to frame the public page of this form (CSP frame-ancestors). Only for forms that are open in a live
 * project – anything else keeps the default "frame-ancestors 'none'". Never throws (runs for every page request).
 */
export async function embedOriginsOf(token: string): Promise<string[]> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return [];
  try {
    const f = await openForm(token);
    return (f.embedOrigins ?? []).filter((o) => /^https:\/\/[a-z0-9.:-]+$/.test(o));
  } catch {
    return [];
  }
}

const cell = (v: string) => `"${(/^[\s]*[=+@\-]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`;
const STATE_TEXT: Record<string, string> = { new: 'Neu', clarify: 'In Klärung', assigned: 'Zugeordnet', closed: 'Abgeschlossen', spam: 'Spam/abgewiesen' };

/**
 * Submissions of a form as CSV (semicolon, BOM, formulas neutralised): receipt, received, state, then one column per
 * current field (sections left out). Answers come from the delivery receipt – only items the person may see
 * (`intakeCondition`) and never items shortened by retention. Files appear by name.
 */
/** 0.310: submissions as rows – shared by CSV and Excel (numbers stay numbers in Excel) */
async function exportRows(ctx: IntakeCtx, formId: string) {
  const [f] = await db.select().from(intakeForm).where(and(eq(intakeForm.id, formId), eq(intakeForm.projectId, ctx.projectId)));
  if (!f) throw notFound('Dieses Formular gibt es nicht mehr.');
  const fields = (f.fields as FormField[]).filter((x) => x.kind !== 'section');
  const items = await db
    .select({ id: intakeItem.id, receipt: intakeItem.receipt, receivedAt: intakeItem.receivedAt, state: intakeItem.state, waitlisted: intakeItem.waitlisted, payload: intakeReceipt.payload, messageId: intakeReceipt.messageId })
    .from(intakeItem)
    .leftJoin(intakeReceipt, and(eq(intakeReceipt.itemId, intakeItem.id), sql`${intakeReceipt.externalId} like 's:%'`))
    .where(and(eq(intakeItem.formId, f.id), isNull(intakeItem.redactedAt), intakeCondition(ctx.access, intakeItem.areaId, intakeItem.assigneeId)))
    .orderBy(asc(intakeItem.receivedAt), asc(intakeItem.id));
  const ids = items.map((i) => i.id);
  const files = ids.length ? await db.select({ itemId: schema.intakeAttachment.itemId, name: schema.intakeAttachment.name }).from(schema.intakeAttachment).where(inArray(schema.intakeAttachment.itemId, ids)) : [];
  const fileNames = new Map<string, string[]>();
  for (const x of files) fileNames.set(x.itemId, [...(fileNames.get(x.itemId) ?? []), x.name]);
  const show = (fd: FormField, v: FormAnswer | undefined, itemId: string) => {
    if (fd.kind === 'file') return v ? (fileNames.get(itemId) ?? []).join(', ') : '';
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'ja' : 'nein';
    if (Array.isArray(v)) return v.join('; ');
    return String(v);
  };
  const tz = config.timeZone;
  const when = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(d);
  const head = ['Quittung', 'Eingegangen', 'Zustand', ...fields.map((x) => x.label), ...(f.waitlist ? ['Warteliste'] : [])];
  const rows = items.map((i) => {
    const answers = ((i.payload as { answers?: Record<string, FormAnswer> } | null)?.answers ?? {}) as Record<string, FormAnswer>;
    return [i.receipt, when(i.receivedAt), STATE_TEXT[i.state] ?? i.state, ...fields.map((fd) => show(fd, answers[fd.key], i.id)), ...(f.waitlist ? [i.waitlisted ? 'ja' : ''] : [])];
  });
  const slugTitle = f.title.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'formular';
  return { title: f.title, fields, head, rows, base: `${slugTitle}-${new Date().toISOString().slice(0, 10)}` };
}

export async function exportCsv(ctx: IntakeCtx, formId: string): Promise<{ name: string; body: string; rows: number }> {
  const r = await exportRows(ctx, formId);
  // German spreadsheets: decimal comma in number answers
  const rows = r.rows.map((row) => row.map((v, j) => (j >= 3 && r.fields[j - 3]?.kind === 'number' ? v.replace('.', ',') : v)));
  return { name: `${r.base}.csv`, body: '﻿' + [r.head, ...rows].map((x) => x.map(cell).join(';')).join('\r\n'), rows: rows.length };
}

/** 0.310: the same as a real Excel file – header row with filter, number answers as numbers, second sheet with the export facts */
export async function exportXlsx(ctx: IntakeCtx, formId: string): Promise<{ name: string; body: Uint8Array; rows: number }> {
  const r = await exportRows(ctx, formId);
  const rows = r.rows.map((row) => row.map((v, j) => (j >= 3 && r.fields[j - 3]?.kind === 'number' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v)));
  const brand = await publicBrand(ctx.projectId);
  const body = xlsx(
    [
      { name: 'Einreichungen', header: true, rows: [r.head, ...rows], widths: [14, 18, 14, ...r.fields.map((f) => (f.kind === 'long' ? 50 : 24))] },
      { name: 'Exportstand', header: true, rows: [['Angabe', 'Wert'], ['Formular', r.title], ['Exportiert', new Intl.DateTimeFormat('sv-SE', { timeZone: config.timeZone, dateStyle: 'short', timeStyle: 'short' }).format(new Date())], ['Einreichungen', rows.length]], widths: [22, 60] },
    ],
    brand.color ?? undefined,
  );
  return { name: `${r.base}.xlsx`, body, rows: rows.length };
}

/** ADR 0317: computing task for an open form with the extra protection */
export async function formChallenge(token: string) {
  const f = await openForm(token);
  if (!f.challenge) throw notFound();
  return createChallenge(f.id);
}
