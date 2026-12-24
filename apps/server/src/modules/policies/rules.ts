import { POLICY_KEYS, type Policies, type PolicyKey } from '@werft/contracts';
import { eq, sql, type SQL, type AnyColumn } from 'drizzle-orm';
import { currentRequest } from '../../platform/request.js';
import { forbidden } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';

/**
 * F7, ADR 0282: policies – pure checks without dependencies on other modules (used by workspaces, shares, project
 * links, calendar, integrations, guests). Instance values are loaded with the runtime settings (all processes, on
 * change); workspace values come from the workspace row. Effective = instance AND workspace; missing = on.
 */
let instance: Policies = {};
export const setInstancePolicies = (p: Policies | null | undefined) => {
  instance = p ?? {};
};
export const instancePolicies = (): Policies => instance;

export const full = (p: Policies | null | undefined): Record<PolicyKey, boolean> => Object.fromEntries(POLICY_KEYS.map((k) => [k, p?.[k] !== false])) as Record<PolicyKey, boolean>;
export const allows = (workspacePolicies: Policies | null | undefined, key: PolicyKey) => instance[key] !== false && workspacePolicies?.[key] !== false;

const MESSAGE: Record<PolicyKey, string> = {
  guests: 'Gäste einladen ist durch eine Richtlinie abgeschaltet.',
  shareLinks: 'Freigabelinks sind durch eine Richtlinie abgeschaltet.',
  projectLinks: 'Projektlinks sind durch eine Richtlinie abgeschaltet.',
  calendarFeeds: 'Kalender-Abos sind durch eine Richtlinie abgeschaltet.',
  apiTokens: 'API-Zugänge sind durch eine Richtlinie abgeschaltet.',
  webhooks: 'Webhooks sind durch eine Richtlinie abgeschaltet.',
  ai: 'KI-Funktionen sind durch eine Richtlinie abgeschaltet.',
  externalStorage: 'Externe Speicher sind durch eine Richtlinie abgeschaltet.',
  caldav: 'CalDAV-Zugänge sind durch eine Richtlinie abgeschaltet.',
};
export const policyMessage = (key: PolicyKey) => MESSAGE[key];

export async function workspacePolicies(workspaceId: string, q: Tx | typeof db = db): Promise<Policies> {
  const [w] = await q.select({ settings: schema.workspace.settings }).from(schema.workspace).where(eq(schema.workspace.id, workspaceId));
  return w?.settings?.policies ?? {};
}
export async function policyAllows(workspaceId: string, key: PolicyKey, q: Tx | typeof db = db): Promise<boolean> {
  if (instance[key] === false) return false;
  return (await workspacePolicies(workspaceId, q))[key] !== false;
}
/** Creating something the policy covers: 403 with a clear reason */
export async function requirePolicy(workspaceId: string, key: PolicyKey, q: Tx | typeof db = db): Promise<void> {
  if (!(await policyAllows(workspaceId, key, q))) throw forbidden(MESSAGE[key]);
}
export function requireInstancePolicy(key: PolicyKey): void {
  if (instance[key] === false) throw forbidden(MESSAGE[key]);
}

/**
 * ADR 0375: reads across workspaces (search, notifications, „Mein Tag“, …) through an API or MCP access leave out
 * workspaces that switched API access off – the same rule `requireWorkspace`/`requireProject` apply to direct paths.
 * Returns a condition on a workspace id column, or undefined (no filter) for browser, CalDAV and system requests.
 */
export function apiOpenWorkspace(workspaceColumn: AnyColumn | SQL): SQL | undefined {
  const via = currentRequest()?.via;
  if (via !== 'api' && via !== 'mcp') return undefined;
  return sql`coalesce((select api_ws.settings->'policies'->>'apiTokens' from workspace api_ws where api_ws.id = ${workspaceColumn}), 'true') <> 'false'`;
}
/** ADR 0375: the same rule for rows already loaded (true = may be shown) */
export async function apiOpenWorkspaces(workspaceIds: Iterable<string>, q: Tx | typeof db = db): Promise<(workspaceId: string) => boolean> {
  const via = currentRequest()?.via;
  if (via !== 'api' && via !== 'mcp') return () => true;
  const ok = new Map<string, boolean>();
  for (const w of new Set(workspaceIds)) ok.set(w, (await workspacePolicies(w, q)).apiTokens !== false);
  return (w) => ok.get(w) ?? false;
}
