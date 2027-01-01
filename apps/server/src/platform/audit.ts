import { eq, lt } from 'drizzle-orm';
import { db, schema, type Tx } from './db/index.js';
import { currentRequest } from './request.js';

/**
 * ADR 0281: audit log. One function for every security-relevant action; operations of the kinds below are recorded
 * automatically by `runOperation` (same transaction as the change). Details are sanitised: no secrets, no content,
 * bounded size. IP and channel (web, api, scim, mcp, system) come from the request context.
 */
export interface AuditEntry {
  action: string;
  actorId?: string | null;
  actorEmail?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  target?: string | null;
  detail?: unknown;
  via?: string;
  ip?: string | null;
}

/** Operation kinds that change access, rights, settings, or remove or bring in data in bulk */
const AUDITED = [
  /^member\./, /^invitation\./, /^workspace\./, /^team(\.|$)/, /^user\./,
  /^project\.(create|member|guest|invitation|role|emergency|link|workspace|purge|trash|untrash|duplicate)/,
  /^area\.member\./, /^linkrole\./, /^people\.access$/, /^messenger\.access$/, /^external\./, /^share\./, /^calendar\.feed/,
  /^api-token\./, /^caldav\./, /^scim-token\./, /^webhook\./, /^identity\./, /^instance\./, /^admin\./, /^appearance\./,
  /^task\.import/, /^pages\.import$/, /^intake\.retention$/,
  // ADR 0301: rules act on behalf of the project lead; approvals are evidence; rates, billing and budget settings are money
  /^automation\.(create|update|remove|package|reassign)$/, /^approval\.(request|decide|withdraw|run\.(start|substitute|withdraw))$/,
  /^time\.(rate\.|billing$)/, /^budget\.settings$/,
];
export const audited = (kind: string) => AUDITED.some((r) => r.test(kind));

const SECRET = /secret|password|passwort|token|apikey|api_key|accesskey|privatekey|certificate|credential|code$|^key$/i;
/** ADR 0301: free text (comments, notes, messages) is content – recorded only as „present“ */
const CONTENT = /^(comment|body|note|notes|text|message|description|content)$/i;
export function sanitize(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.length > 200 ? `${v.slice(0, 200)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (depth >= 3) return '…';
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => sanitize(x, depth + 1));
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 30)) {
      if (k === 'opId' || k === 'expectedVersion') continue;
      out[k] = SECRET.test(k) ? (x ? '[entfernt]' : null) : CONTENT.test(k) && typeof x === 'string' ? (x ? '[Text]' : null) : sanitize(x, depth + 1);
    }
    return out;
  }
  return null;
}

export async function audit(q: Tx | typeof db, e: AuditEntry): Promise<void> {
  const r = currentRequest();
  let email = e.actorEmail ?? null;
  if (!email && e.actorId) email = (await q.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, e.actorId)))[0]?.email ?? null;
  await q.insert(schema.auditLog).values({
    action: e.action.slice(0, 80),
    actorId: e.actorId ?? null,
    actorEmail: email,
    workspaceId: e.workspaceId ?? null,
    projectId: e.projectId ?? null,
    target: e.target?.slice(0, 200) ?? null,
    via: e.via ?? r?.via ?? 'system',
    ip: e.ip ?? r?.ip ?? null,
    detail: e.detail === undefined ? null : (sanitize(e.detail) as never),
  });
  // ADR 0302: security alerts (same transaction; failures never reach the recorded action)
  await (await import('../modules/administration/alerts.js')).evaluateAlert(q, { ...e, actorEmail: email, ip: e.ip ?? r?.ip ?? null, detail: e.detail === undefined ? undefined : sanitize(e.detail) });
}

/** Audit an operation: the scope names a workspace or project (else instance or a person) */
export async function auditOperation(tx: Tx, op: { scope: string; actorId: string; kind: string; request: unknown }): Promise<void> {
  let workspaceId: string | null = null;
  let projectId: string | null = null;
  if (/^[0-9a-f-]{36}$/.test(op.scope)) {
    const [p] = await tx.select({ id: schema.project.id, ws: schema.project.workspaceId }).from(schema.project).where(eq(schema.project.id, op.scope));
    if (p) [projectId, workspaceId] = [p.id, p.ws];
    else if ((await tx.select({ id: schema.workspace.id }).from(schema.workspace).where(eq(schema.workspace.id, op.scope))).length) workspaceId = op.scope;
  }
  const req = (op.request ?? {}) as Record<string, unknown>;
  // ADR 0301: operations scoped to a workspace that name their project (approvals) are filed under that project
  if (!projectId && typeof req.projectId === 'string' && /^[0-9a-f-]{36}$/.test(req.projectId)) {
    const [p] = await tx.select({ id: schema.project.id, ws: schema.project.workspaceId }).from(schema.project).where(eq(schema.project.id, req.projectId));
    if (p && (!workspaceId || p.ws === workspaceId)) [projectId, workspaceId] = [p.id, p.ws];
  }
  const target = ['userId', 'memberId', 'email', 'id', 'workspaceId', 'projectId'].map((k) => req[k]).find((v) => typeof v === 'string') as string | undefined;
  await audit(tx, { action: op.kind, actorId: op.actorId, workspaceId, projectId, target: target ?? null, detail: req });
}

/** Retention (days) – housekeeping removes older entries */
export async function pruneAudit(days: number): Promise<void> {
  await db.delete(schema.auditLog).where(lt(schema.auditLog.at, new Date(Date.now() - days * 86_400_000)));
}

/**
 * ADR 0301: refused access (403) – the first refusal per person (or address) and path within ten minutes is recorded;
 * repeats in that window are counted and reported with the next entry, so probing shows without flooding the log.
 */
const denied = new Map<string, { at: number; n: number }>();
/** Entries written without awaiting (403 after the response) – tests wait for them before resetting the database */
const pending = new Set<Promise<unknown>>();
export function auditInBackground(work: Promise<unknown>): void {
  const p = work.catch(() => {}).finally(() => pending.delete(p));
  pending.add(p);
}
/** Resolves once every background audit entry has been written */
export async function settleAudit(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
const WINDOW = 10 * 60_000;
export async function auditDenied(actorId: string | null, method: string, path: string): Promise<void> {
  const p = path.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id').replace(/\/\d+(?=\/|$)/g, '/:n').slice(0, 120);
  const key = `${actorId ?? currentRequest()?.ip ?? '?'}|${method} ${p}`;
  const now = Date.now();
  const cur = denied.get(key);
  if (cur && now - cur.at < WINDOW) {
    cur.n++;
    return;
  }
  if (denied.size > 5000) for (const [k, v] of denied) if (now - v.at >= WINDOW) denied.delete(k);
  denied.set(key, { at: now, n: 0 });
  await audit(db, { action: 'access.denied', actorId, target: `${method} ${p}`, detail: cur?.n ? { repeatsBefore: cur.n } : undefined });
}
