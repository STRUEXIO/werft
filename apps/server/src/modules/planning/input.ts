import { z } from 'zod';
import { planDayValid, planZoneValid } from '@werft/domain';
export const planOp = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const planDay = z.string().refine(planDayValid, 'Ungültiges Datum.');
export const planZone = z.string().refine(planZoneValid, 'Ungültige Zeitzone.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const windows = z
  .array(
    z
      .object({ start: time, end: time })
      .strict()
      .refine((w) => w.start !== w.end, 'Beginn und Ende müssen verschieden sein.'),
  )
  .max(8);
export const prefsInput = z
  .object({
    opId: planOp,
    expectedVersion: z.number().int().min(0),
    zone: planZone,
    confirmed: z.boolean(),
    windows: z.record(z.enum(['0', '1', '2', '3', '4', '5', '6']), windows),
    overrides: z.record(planDay, windows).refine((o) => Object.keys(o).length <= 366),
    minGap: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(30), z.literal(60)]),
    bufferBefore: z.number().int().min(0).max(120),
    bufferAfter: z.number().int().min(0).max(120),
  })
  .strict();
export const blockInput = z
  .object({
    opId: planOp,
    id: z.uuid(),
    expectedVersion: z.number().int().min(0),
    taskId: z.uuid().nullable(),
    title: z.string().trim().max(200),
    kind: z.enum(['task', 'focus', 'break', 'travel', 'other']),
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
    zone: planZone,
    state: z.enum(['planned', 'performed', 'skipped', 'inactive']),
    confirmation: z.string().max(160).optional(),
  })
  .strict()
  .refine((b) => (b.kind === 'task') === (b.taskId !== null), 'Aufgabenbezug und Blockart passen nicht zusammen.')
  .refine((b) => b.taskId !== null || b.title.length > 0, 'Bitte einen Titel angeben.')
  .refine(
    (b) => Date.parse(b.end) - Date.parse(b.start) >= 60000 && Date.parse(b.end) - Date.parse(b.start) <= 86400000,
    'Dauer muss zwischen einer Minute und 24 Stunden liegen.',
  );
export const deleteInput = z.object({ opId: planOp, expectedVersion: z.number().int().min(1) }).strict();
export const connectInput = z
  .object({
    opId: planOp,
    provider: z.enum(['ics', 'caldav']),
    url: z.url().max(4096),
    name: z.string().trim().min(1).max(120),
    username: z.string().max(256).optional(),
    password: z.string().max(4096).optional(),
    zone: planZone,
  })
  .strict();
export const connectionInput = z
  .object({
    opId: planOp,
    expectedVersion: z.number().int().min(1),
    name: z.string().trim().min(1).max(120),
    paused: z.boolean(),
  })
  .strict();
export const sourceInput = z
  .object({
    opId: planOp,
    expectedVersion: z.number().int().min(1),
    enabled: z.boolean(),
    display: z.enum(['details', 'busy', 'hidden']),
    blocksTime: z.boolean(),
    allDayPolicy: z.enum(['provider', 'hint', 'busy']),
    useBuffer: z.boolean(),
    color: z.string().regex(/^#[a-fA-F0-9]{6}$/),
    zone: planZone,
  })
  .strict();
export const oauthApplicationInput = z.object({
  clientId: z.string().trim().min(1).max(512).regex(/^[^\s\x00-\x1f]+$/),
  clientSecret: z.string().trim().min(1).max(4096).optional(),
  tenant: z.string().trim().toLowerCase()
    .regex(/^(common|organizations|consumers|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/)
    .default('common'),
}).strict();
export const oauthInput = z
  .object({
    provider: z.enum(['google', 'microsoft']),
    reconnectId: z.uuid().optional(),
    expectedVersion: z.number().int().min(1).optional(),
    application: oauthApplicationInput.optional(),
    zone: planZone,
    returnTo: z.enum(['web', 'native']).default('web'),
  })
  .strict();
