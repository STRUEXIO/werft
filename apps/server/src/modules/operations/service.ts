import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import type { MailPollResultDto, OperationsDto, QuarantineReason } from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { intakeQuarantine } from '../intake/schema.js';
import { pollMailbox, pollStatus } from '../intake/mail.js';
import { automationRule, automationRun } from '../automations/schema.js';

/**
 * Betriebsansicht (ADR 0068): Zustand von Mail-Abruf, Quarantäne, Regeln und Aufträgen für Instanz-Admins. Grundsatz
 * „Instanz-Admins sehen ohne Mitgliedschaft keine Inhalte“: nur Zähler, Zeiten, Gründe aus festen Texten,
 * Arbeitsgruppen-Namen und Absender-Domains – nie Betreff, Adressen, Projekt-, Regel- oder Aufgabentitel.
 */
const REASONS: QuarantineReason[] = ['unrouted', 'paused', 'archived', 'reply', 'error'];
export const pollSeconds = () => Number(process.env.IMAP_POLL_SECONDS ?? 60);

function domainOf(address: string | null): string | null {
  const m = address?.match(/@([^\s>@]+)>?\s*$/);
  return m ? m[1]!.toLowerCase() : null;
}

export async function overview(): Promise<OperationsDto> {
  const week = new Date(Date.now() - 7 * 86_400_000);
  const fortnight = new Date(Date.now() - 14 * 86_400_000);
  const ws = schema.workspace;

  const [qCounts, qItems, ruleCounts, runCounts, errorRules, failedRuns, jobCounts, failedJobs] = await Promise.all([
    db.select({ reason: intakeQuarantine.reason, n: sql<number>`count(*)::int` }).from(intakeQuarantine).groupBy(intakeQuarantine.reason),
    db.select({ id: intakeQuarantine.id, at: intakeQuarantine.createdAt, reason: intakeQuarantine.reason, from: intakeQuarantine.fromAddress, detail: intakeQuarantine.detail }).from(intakeQuarantine).orderBy(desc(intakeQuarantine.createdAt)).limit(50),
    db.select({ state: automationRule.state, n: sql<number>`count(*)::int` }).from(automationRule).groupBy(automationRule.state),
    db.select({ state: automationRun.state, n: sql<number>`count(*)::int` }).from(automationRun).where(gte(automationRun.createdAt, week)).groupBy(automationRun.state),
    db
      .select({ id: automationRule.id, workspace: ws.name, recipe: automationRule.recipe, problem: automationRule.problem, since: automationRule.updatedAt })
      .from(automationRule)
      .innerJoin(ws, eq(ws.id, automationRule.workspaceId))
      .where(eq(automationRule.state, 'error'))
      .orderBy(desc(automationRule.updatedAt))
      .limit(50),
    db
      .select({ workspace: ws.name, recipe: automationRule.recipe, count: sql<number>`count(*)::int`, lastAt: sql<Date>`max(${automationRun.createdAt})` })
      .from(automationRun)
      .innerJoin(automationRule, eq(automationRule.id, automationRun.ruleId))
      .innerJoin(ws, eq(ws.id, automationRun.workspaceId))
      .where(and(eq(automationRun.state, 'failed'), gte(automationRun.createdAt, week)))
      .groupBy(ws.name, automationRule.recipe)
      .orderBy(sql`max(${automationRun.createdAt}) desc`)
      .limit(50),
    db.select({ status: schema.job.status, n: sql<number>`count(*)::int` }).from(schema.job).where(sql`${schema.job.status} in ('pending','running')`).groupBy(schema.job.status),
    db
      .select({
        kind: schema.job.kind,
        count: sql<number>`count(*)::int`,
        lastAt: sql<Date>`max(${schema.job.finishedAt})`,
        lastError: sql<string | null>`(array_agg(${schema.job.lastError} order by ${schema.job.finishedAt} desc))[1]`,
      })
      .from(schema.job)
      .where(and(eq(schema.job.status, 'failed'), gte(schema.job.finishedAt, fortnight)))
      .groupBy(schema.job.kind),
  ]);

  const byReason = Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<QuarantineReason, number>;
  for (const r of qCounts) byReason[r.reason] = r.n;
  const count = <T extends string>(rows: { k: T; n: number }[], k: T) => rows.find((r) => r.k === k)?.n ?? 0;
  const rules = ruleCounts.map((r) => ({ k: r.state, n: r.n }));
  const runs = runCounts.map((r) => ({ k: r.state, n: r.n }));
  const jobs = jobCounts.map((r) => ({ k: r.status, n: r.n }));
  const poll = pollStatus();
  const iso = (d: Date | string) => new Date(d).toISOString();

  return {
    checkedAt: new Date().toISOString(),
    mail: {
      configured: !!config.imap,
      server: config.imap ? `${config.imap.host}:${config.imap.port} · ${config.imap.mailbox}` : null,
      address: config.imap?.address ?? null,
      pollSeconds: pollSeconds(),
      lastPoll: poll.lastPoll ? { ...poll.lastPoll, at: poll.lastPoll.at.toISOString() } : null,
      lastSuccessAt: poll.lastSuccessAt?.toISOString() ?? null,
    },
    quarantine: {
      retentionDays: config.quarantineDays,
      total: qCounts.reduce((a, r) => a + r.n, 0),
      byReason,
      // Detail nur bei technischen Fehlern (Parser-/Datenbankmeldung), nie bei Zuordnungsgründen
      items: qItems.map((q) => ({ id: q.id, at: q.at.toISOString(), reason: q.reason, senderDomain: domainOf(q.from), detail: q.reason === 'error' ? (q.detail ?? '').slice(0, 200) || null : null })),
    },
    automations: {
      rules: { active: count(rules, 'active'), paused: count(rules, 'paused'), error: count(rules, 'error') },
      runs: { done: count(runs, 'done'), skipped: count(runs, 'skipped'), failed: count(runs, 'failed') },
      errorRules: errorRules.map((r) => ({ ...r, since: r.since.toISOString() })),
      failedRuns: failedRuns.map((r) => ({ ...r, lastAt: iso(r.lastAt) })),
    },
    jobs: {
      pending: count(jobs, 'pending'),
      running: count(jobs, 'running'),
      failed: failedJobs.map((j) => ({ kind: j.kind, count: j.count, lastAt: iso(j.lastAt), lastError: j.lastError ? j.lastError.slice(0, 200) : null })).sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    },
  };
}

/** Quarantäne-Eintrag verwerfen (die Mail bleibt im Postfach; nur der Vermerk verschwindet) */
export async function discardQuarantine(user: SessionUser, id: string, opId: string) {
  return runOperation({ scope: 'instance', actorId: user.id, opId, kind: 'admin.quarantine.discard', request: { id } }, 200, async (tx) => {
    const gone = await tx.delete(intakeQuarantine).where(eq(intakeQuarantine.id, id)).returning({ id: intakeQuarantine.id });
    return { id, removed: gone.length > 0 };
  });
}

/** Sofort abrufen (statt auf das Intervall zu warten) – Ergebnis wie im regulären Abruf */
export async function pollNow(): Promise<MailPollResultDto> {
  try {
    const r = await pollMailbox();
    if (!r) {
      const s = pollStatus().lastPoll;
      return { ok: s?.ok ?? true, seen: 0, results: {}, error: s?.ok === false ? s.error : null };
    }
    return { ok: true, seen: r.seen, results: r.results, error: null };
  } catch {
    const s = pollStatus().lastPoll;
    return { ok: false, seen: 0, results: {}, error: s?.error ?? 'Abruf fehlgeschlagen.' };
  }
}

/** Aufbewahrung: Quarantäne-Vermerke (mit Absender und Betreff) nach `WERFT_QUARANTINE_DAYS` Tagen löschen */
export async function purgeQuarantine(days = config.quarantineDays): Promise<number> {
  const gone = await db.delete(intakeQuarantine).where(lt(intakeQuarantine.createdAt, new Date(Date.now() - days * 86_400_000))).returning({ id: intakeQuarantine.id });
  return gone.length;
}
