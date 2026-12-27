import { randomUUID } from 'node:crypto';
import { and, eq, lte } from 'drizzle-orm';
import { config } from '../../app/config.js';
import { db, schema as s } from '../../platform/db/index.js';
import { requireEntity } from '../projects/policy.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { agent as a, taskAgent as ta } from './schema.js';
import { change } from './service.js';
import { followingStart } from './daily.js';

export async function sweepAgentSchedules() {
  if (!config.agents) return;
  const rows = await db.select({ assignment: ta, version: s.task.version, target: a.apiTarget, device: a.device })
    .from(ta).innerJoin(s.task, eq(s.task.id, ta.taskId)).innerJoin(a, eq(a.id, ta.agentId))
    .where(lte(ta.nextStart, new Date())).orderBy(ta.nextStart).limit(100);
  for (const { assignment, version, target, device } of rows) {
    const { taskId, workspaceId, projectId, agentId, scheduledBy, revision, nextStart } = assignment;
    if (!nextStart || !scheduledBy) continue;
    try {
      if (Date.now() - nextStart.getTime() < 15 * 60_000) {
        const [actor] = await db.select().from(s.user).where(eq(s.user.id, scheduledBy));
        if (actor && (await requireWorkspace(actor, workspaceId)).role === 'admin') {
          const { project, role, access, areaId } = await requireEntity(actor, 'task', taskId);
          if (project.id === projectId && project.workspaceId === workspaceId && !project.archivedAt && !project.trashedAt &&
              role !== 'guest' && !access.stage && !access.tools) {
            await change({ ctx: { actor, workspaceId, projectId, role, access, areaId }, taskId, admin: true }, {
              action: 'start', opId: randomUUID(), agentId, assignmentRevision: revision, version,
              target: target ?? undefined, allowCodex: device === 'Werft Codex', allowMcp: device === 'Werft MCP',
            }, nextStart);
            continue;
          }
        }
      }
    } catch {
      // Denied starts roll back the entire operation. Never retry a missed slot.
    }
    await db.update(ta).set({ nextStart: followingStart(assignment.schedule, nextStart), skipped: true })
      .where(and(eq(ta.taskId, taskId), eq(ta.revision, revision), eq(ta.nextStart, nextStart)));
  }
}
