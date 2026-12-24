import { audited, auditOperation } from './audit.js';
import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { AppError } from '../app/errors.js';
import { db, schema, txRetry, type Tx } from './db/index.js';

export interface OpContext {
  /** Workspace ID or instance for instance-wide actions */
  scope: string;
  actorId: string;
  opId: string;
  kind: string;
  /** Enter without opId – recognizes a reused opId with different content */
  request: unknown;
}

export interface OpResult<T> {
  status: 200 | 201;
  body: T;
  /** true = result comes from an earlier, identical transfer */
  replayed: boolean;
}

function hashOf(kind: string, request: unknown): string {
  return createHash('sha256').update(kind).update('\0').update(JSON.stringify(request ?? null)).digest('hex');
}

/**
 * Mandatory expiration of a change (guideline, page 6): 1. opId reserve in the area of tenant and person
 * (primary key, secure in parallel), 2. already processed → saved result back (rights are checked by the caller
 * BEFORE this call again), 3. otherwise change + event + save result in the same transaction.
 */
export async function runOperation<T>(
  op: OpContext,
  status: 200 | 201,
  fn: (tx: Tx) => Promise<T>,
  /** What is permanently stored (e.g. without unique secrets such as invitation links) */
  redact: (body: T) => T = (b) => b,
): Promise<OpResult<T>> {
  const requestHash = hashOf(op.kind, op.request);
  return txRetry(`op ${op.kind}`, async (tx) => {
    const inserted = await tx
      .insert(schema.operation)
      .values({ scope: op.scope, actorId: op.actorId, opId: op.opId, kind: op.kind, requestHash, status, response: null })
      .onConflictDoNothing()
      .returning({ opId: schema.operation.opId });
    if (!inserted.length) {
      const [prev] = await tx
        .select()
        .from(schema.operation)
        .where(and(eq(schema.operation.scope, op.scope), eq(schema.operation.actorId, op.actorId), eq(schema.operation.opId, op.opId)));
      if (!prev || prev.requestHash !== requestHash || prev.kind !== op.kind) {
        throw new AppError(409, 'op_conflict', 'Diese Operations-ID wurde bereits für eine andere Änderung verwendet.');
      }
      return { status: prev.status as 200 | 201, body: prev.response as T, replayed: true };
    }
    const body = await fn(tx);
    // ADR 0281: security-relevant changes land in the audit log in the same transaction
    if (audited(op.kind)) await auditOperation(tx, op);
    await tx
      .update(schema.operation)
      .set({ response: redact(body) as never })
      .where(and(eq(schema.operation.scope, op.scope), eq(schema.operation.actorId, op.actorId), eq(schema.operation.opId, op.opId)));
    return { status, body, replayed: false };
  });
}

/** Clean up old operations (repetitions after more than 7 days are considered new intentions) */
export async function pruneOperations(): Promise<void> {
  await db.delete(schema.operation).where(lt(schema.operation.createdAt, new Date(Date.now() - 7 * 86_400_000)));
}
