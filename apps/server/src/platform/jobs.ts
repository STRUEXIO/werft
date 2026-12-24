import { and, eq, lt, sql as dsql } from 'drizzle-orm';
import { db, schema, type Tx } from './db/index.js';

/**
 * Dauerhafte Aufträge (Leitlinie, Seite 10). Einreihen immer in der fachlichen Transaktion; ausgeführt wird
 * nach dem Commit von `startJobWorker` mit `FOR UPDATE SKIP LOCKED` (mehrere Instanzen sicher), begrenzten
 * Wiederholungen und wachsendem Abstand. Ein abgebrochener Prozess hinterlässt `running`-Aufträge, die nach
 * Ablauf von `STALE_MS` wieder aufgenommen werden – Handler müssen daher idempotent sein.
 */
export type JobHandler = (payload: unknown) => Promise<void>;
const handlers = new Map<string, JobHandler>();

export function registerJob(kind: string, handler: JobHandler): void {
  handlers.set(kind, handler);
}

export async function enqueueJob(q: Tx | typeof db, kind: string, payload: unknown, opts: { runAt?: Date; maxAttempts?: number } = {}) {
  await q.insert(schema.job).values({
    kind,
    payload: payload as never,
    runAt: opts.runAt ?? new Date(),
    maxAttempts: opts.maxAttempts ?? 6,
  });
}

const STALE_MS = 10 * 60_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;
let wake: (() => void) | undefined;

/** Einen fälligen Auftrag holen und ausführen; true, wenn einer lief */
export async function runOneJob(): Promise<boolean> {
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx.execute<{ id: number; kind: string; payload: unknown; attempts: number; max_attempts: number }>(dsql`
      select id, kind, payload, attempts, max_attempts from job
      where (status = 'pending' and run_at <= now())
         or (status = 'running' and locked_at < now() - make_interval(secs => ${STALE_MS / 1000}))
      order by run_at
      limit 1
      for update skip locked`);
    const job = rows[0];
    if (!job) return null;
    await tx
      .update(schema.job)
      .set({ status: 'running', lockedAt: new Date(), attempts: job.attempts + 1 })
      .where(eq(schema.job.id, job.id));
    return { ...job, attempts: job.attempts + 1 };
  });
  if (!claimed) return false;
  const handler = handlers.get(claimed.kind);
  try {
    if (!handler) throw new Error(`Kein Handler für Auftrag „${claimed.kind}“`);
    await handler(claimed.payload);
    await db.update(schema.job).set({ status: 'done', finishedAt: new Date(), lastError: null }).where(eq(schema.job.id, claimed.id));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failed = claimed.attempts >= claimed.max_attempts;
    // 30 s, 2 min, 8 min, 32 min … (höchstens 6 h)
    const delay = Math.min(6 * 3_600_000, 30_000 * 4 ** (claimed.attempts - 1));
    await db
      .update(schema.job)
      .set(failed ? { status: 'failed', lastError: message, finishedAt: new Date() } : { status: 'pending', lastError: message, runAt: new Date(Date.now() + delay) })
      .where(eq(schema.job.id, claimed.id));
    console.error(JSON.stringify({ level: failed ? 'error' : 'warn', job: claimed.kind, id: claimed.id, attempt: claimed.attempts, error: message }));
  }
  return true;
}

export function startJobWorker(intervalMs = 5_000): void {
  stopped = false;
  const loop = async () => {
    if (stopped) return;
    try {
      while (!stopped && (await runOneJob())) {
        /* alle fälligen abarbeiten */
      }
    } catch (err) {
      console.error('Auftragsarbeiter', err);
    }
    if (stopped) return;
    await new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, intervalMs);
    });
    void loop();
  };
  void loop();
}

/** Nach dem Einreihen sofort nachsehen, statt auf den nächsten Takt zu warten */
export function kickJobWorker(): void {
  clearTimeout(timer);
  wake?.();
}

export function stopJobWorker(): void {
  stopped = true;
  clearTimeout(timer);
  wake?.();
}

/** Erledigte Aufträge nach 14 Tagen entfernen */
export async function pruneJobs(): Promise<void> {
  await db.delete(schema.job).where(and(eq(schema.job.status, 'done'), lt(schema.job.finishedAt, new Date(Date.now() - 14 * 86_400_000))));
}
