import { audited, auditOperation } from './audit.js';
import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { AppError } from '../app/errors.js';
import { db, schema, txRetry, type Tx } from './db/index.js';

export interface OpContext {
  /** Workspace-ID oder „instance“ für instanzweite Aktionen */
  scope: string;
  actorId: string;
  opId: string;
  kind: string;
  /** Eingabe ohne opId – erkennt eine wiederverwendete opId mit anderem Inhalt */
  request: unknown;
}

export interface OpResult<T> {
  status: 200 | 201;
  body: T;
  /** true = Ergebnis stammt aus einer früheren, identischen Übertragung */
  replayed: boolean;
}

function hashOf(kind: string, request: unknown): string {
  return createHash('sha256').update(kind).update('\0').update(JSON.stringify(request ?? null)).digest('hex');
}

/**
 * Verbindlicher Ablauf einer Änderung (Leitlinie, Seite 6):
 * 1. opId im Bereich von Mandant und Person reservieren (Primärschlüssel, parallel sicher),
 * 2. bereits verarbeitet → gespeichertes Ergebnis zurück (Rechte prüft der Aufrufer VOR diesem Aufruf erneut),
 * 3. sonst Änderung + Ereignis + Ergebnis in derselben Transaktion speichern.
 */
export async function runOperation<T>(
  op: OpContext,
  status: 200 | 201,
  fn: (tx: Tx) => Promise<T>,
  /** Was dauerhaft gespeichert wird (z. B. ohne einmalige Geheimnisse wie Einladungslinks) */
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

/** Alte Operationen aufräumen (Wiederholungen nach mehr als 7 Tagen gelten als neue Absicht) */
export async function pruneOperations(): Promise<void> {
  await db.delete(schema.operation).where(lt(schema.operation.createdAt, new Date(Date.now() - 7 * 86_400_000)));
}
