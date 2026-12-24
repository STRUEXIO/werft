import { and, eq } from 'drizzle-orm';
import type { HintsDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';

const { userHint } = schema;
type Q = Tx | typeof db;
const TIPS = '_tips';

export async function hints(q: Q, userId: string): Promise<HintsDto> {
  const rows = await q.select({ key: userHint.key, state: userHint.state }).from(userHint).where(eq(userHint.userId, userId));
  return { tips: !rows.some((r) => r.key === TIPS && r.state === 'off'), states: Object.fromEntries(rows.filter((r) => r.key !== TIPS).map((r) => [r.key, r.state])) };
}

/** Zustand eines Hinweises setzen oder (null) zurücksetzen; `_tips` schaltet alle Produkttipps */
export async function setHint(actor: SessionUser, input: { opId: string; key: string; state: 'done' | 'dismissed' | 'off' | null }) {
  const { opId, ...request } = input;
  return runOperation<HintsDto>({ scope: 'instance', actorId: actor.id, opId, kind: 'hint.set', request }, 200, async (tx) => {
    if (input.state === null) await tx.delete(userHint).where(and(eq(userHint.userId, actor.id), eq(userHint.key, input.key)));
    else
      await tx
        .insert(userHint)
        .values({ userId: actor.id, key: input.key, state: input.state })
        .onConflictDoUpdate({ target: [userHint.userId, userHint.key], set: { state: input.state, updatedAt: new Date() } });
    return hints(tx, actor.id);
  });
}

/** Alle Hinweise zurücksetzen (Profil: „Hinweise wieder zeigen“) – Tipps sind danach wieder an */
export async function resetHints(actor: SessionUser, opId: string) {
  return runOperation<HintsDto>({ scope: 'instance', actorId: actor.id, opId, kind: 'hint.reset', request: {} }, 200, async (tx) => {
    await tx.delete(userHint).where(eq(userHint.userId, actor.id));
    return hints(tx, actor.id);
  });
}
