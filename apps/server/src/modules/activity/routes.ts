import { Hono } from 'hono';
import { and, desc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import type { ActivityDto, ActivityMeta, ActivityPageDto } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { badRequest } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { requireProject } from '../projects/policy.js';
import { eventCondition } from '../access/service.js';
import { areaScope, scopeCondition } from '../areas/service.js';

/**
 * Verlauf je Projekt bzw. je Aufgabe (Paket P6, Konzept „Aktivitätschronik“). Quelle ist das Ereignisprotokoll –
 * es gibt keine zweite Buchführung. Im Verlauf erscheinen nur Ereignisse mit `meta` (fachlich bedeutsam).
 */
export const activity = new Hono<AppEnv>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const { event, user } = schema;

activity.get('/projects/:pid/activity', async (c) => {
  const actor = requireUser(c);
  const { project, access } = await requireProject(actor, c.req.param('pid'));
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
  const before = c.req.query('before') ? Number(c.req.query('before')) : null;
  if (before !== null && !Number.isSafeInteger(before)) throw badRequest('Ungültiger Cursor.');
  const taskId = c.req.query('task');
  // Audit 0.36 F01: nur Inhalte des gewählten Bereichs (Projektverwaltung gehört zur Gesamtsicht)
  const scope = await areaScope(db, project.id, c.req.query('area'));
  if (taskId && !uuid.test(taskId)) throw badRequest('Ungültige Aufgabe.');
  const rows = await db
    .select({ e: event, actorName: user.name })
    .from(event)
    .leftJoin(user, eq(user.id, event.actorId))
    .where(
      and(
        eq(event.scopeType, 'project'),
        eq(event.scopeId, project.id),
        isNotNull(event.meta),
        isNotNull(event.seq),
        before !== null ? lt(event.seq, before) : undefined,
        taskId ? sql`${event.meta}->>'taskId' = ${taskId}` : undefined,
        // Zugriffsbereich (P15): Inhalte nur aus sichtbaren Bereichen; Gäste sehen nur Inhalte, keine Projektverwaltung
        eventCondition(access),
        access.guest ? eq(event.scoped, true) : undefined,
        scope !== undefined ? and(eq(event.scoped, true), scopeCondition(scope, event.areaId)) : undefined,
      ),
    )
    .orderBy(desc(event.seq))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const body: ActivityPageDto = {
    items: page.map(
      (r): ActivityDto => ({
        seq: r.e.seq!,
        type: r.e.type,
        actorId: r.e.actorId,
        actorName: r.actorName,
        entityId: r.e.entityId,
        meta: r.e.meta as ActivityMeta,
        createdAt: r.e.createdAt.toISOString(),
      }),
    ),
    next: rows.length > limit ? page.at(-1)!.e.seq! : null,
  };
  return c.json(body);
});
