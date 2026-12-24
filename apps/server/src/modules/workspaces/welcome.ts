import { and, eq } from 'drizzle-orm';
import { schema, type Tx } from '../../platform/db/index.js';
import { notifyInbox } from '../../platform/events.js';
import { queuePush } from '../notifications/push.js';
import { rulesFor } from '../notifications/preferences.js';

/** Management confirmation in the same transaction as acceptance; never in case of mere link call. */
export async function notifyInvitationAccepted(tx: Tx, input: { workspaceId: string; workspaceName: string; userId: string; invitedBy: string | null; registered: boolean }) {
  const { user, workspaceMember: wm } = schema;
  const [joined] = await tx.select().from(user).where(eq(user.id, input.userId));
  if (!joined) return;
  const recipients = new Map<string, { email: string; workspace: boolean }>();
  if (input.registered) for (const u of await tx.select().from(user).where(eq(user.isInstanceAdmin, true))) recipients.set(u.id, { email: u.email, workspace: false });
  for (const m of await tx.select({ id: user.id, email: user.email, role: wm.role }).from(wm).innerJoin(user, eq(user.id, wm.userId))
    .where(and(eq(wm.workspaceId, input.workspaceId), eq(wm.suspended, false)))) {
    if (m.role === 'admin' || m.id === input.invitedBy) recipients.set(m.id, { email: m.email, workspace: true });
  }
  recipients.delete(input.userId);
  for (const [userId, recipient] of recipients) {
    const rule = (await rulesFor(tx, userId)).member_joined;
    const [n] = await tx.insert(schema.notification).values({
      workspaceId: input.workspaceId, projectId: null, userId, kind: 'member_joined', actorId: joined.id,
      title: `${joined.name} (${joined.email})`, inbox: rule.inbox,
      targetPath: recipient.workspace ? `/w/${input.workspaceId}/einstellungen` : '/verwaltung',
    }).returning({ id: schema.notification.id });
    await notifyInbox(tx, userId);
    await queuePush(tx, [n!.id], [userId]);
  }
}
