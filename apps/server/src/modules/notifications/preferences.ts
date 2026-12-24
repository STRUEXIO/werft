import { eq, sql } from 'drizzle-orm';
import { DEFAULT_NOTIFY_RULES, resolveNotifyRules, type NotifyDefaultsDto, type NotifyRules } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';

type Q = Tx | typeof db;
export async function defaults(q: Q): Promise<NotifyDefaultsDto> {
  const [row] = await q.select().from(schema.notifyDefaults).where(eq(schema.notifyDefaults.id, 'instance'));
  return { rules: { ...DEFAULT_NOTIFY_RULES, ...row?.rules }, version: row?.version ?? 0 };
}

export async function rulesFor(q: Q, userId: string) {
  const [row] = await q.select({ overrides: schema.notifyPref.overrides }).from(schema.notifyPref).where(eq(schema.notifyPref.userId, userId));
  return resolveNotifyRules((await defaults(q)).rules, row?.overrides ?? {});
}

export async function setDefaults(actor: SessionUser, input: { opId: string; expectedVersion: number; patch: { rules?: NotifyRules } }) {
  const { opId, ...request } = input;
  return runOperation<NotifyDefaultsDto>({ scope: 'instance', actorId: actor.id, opId, kind: 'notify.defaults', request }, 200, async tx => {
    // Gemeinsame Sperre auch vor dem ersten Anlegen des Singleton-Datensatzes.
    await tx.execute(sql`select pg_advisory_xact_lock(731942)`);
    const cur = await defaults(tx);
    if (cur.version !== input.expectedVersion) throw versionConflict(cur);
    const next = { rules: input.patch.rules ?? cur.rules, version: cur.version + 1 };
    await tx.insert(schema.notifyDefaults).values({ id: 'instance', ...next }).onConflictDoUpdate({ target: schema.notifyDefaults.id, set: next });
    return next;
  });
}
