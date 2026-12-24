import type { InstanceLimits } from '@werft/contracts';
import { config } from '../app/config.js';

/**
 * 0.154 ADR 0156: effective limits and deadlines from one Source. Server defaults (environment) are hard caps;
 * the instance can only lower. Loaded at startup and after each change (pg_notify 'shipyard_settings').
 */
let current: InstanceLimits = {};
export const setInstanceLimits = (l: InstanceLimits | null | undefined) => {
  current = l ?? {};
};
export const instanceLimits = (): InstanceLimits => current;

export const serverUploadMb = () => {
  const n = Number(process.env.WERFT_MAX_UPLOAD_MB ?? 50);
  return Number.isFinite(n) && n > 0 ? n : 50;
};
export const effectiveUploadMb = () => (current.maxUploadMb ? Math.min(current.maxUploadMb, serverUploadMb()) : serverUploadMb());

/**
 * Recycle bin period (0.156.1, R156-02). Target value = set deadline (or server default). Shortening creates a
 * promise "previous deadline applies until change + new deadline"; effective is the maximum of target value and
 * all remaining promises. Further changes (including extending, resetting, other settings, restart) do not
 * terminate any promise prematurely - you can only add a new one.
 */
const DAY = 86_400_000;
export const trashTarget = (l: InstanceLimits = current) => l.trashDays ?? config.trashDays;

/** current commitments (including old form), sorted by expiration */
export function trashGuards(l: InstanceLimits = current, now = Date.now()): { days: number; until: string }[] {
  const all = [...(l.trashGuards ?? [])];
  // Old form from 0.154: previous deadline until change + then target value
  if (l.trashPrevDays && l.trashChangedAt) all.push({ days: l.trashPrevDays, until: new Date(Date.parse(l.trashChangedAt) + trashTarget(l) * DAY).toISOString() });
  return all.filter((g) => Number.isFinite(Date.parse(g.until)) && now < Date.parse(g.until)).sort((a, b) => a.until.localeCompare(b.until));
}

export function effectiveTrashDays(now = Date.now(), l: InstanceLimits = current): number {
  return Math.max(trashTarget(l), ...trashGuards(l, now).map((g) => g.days));
}

/**
 * New commitments following a modification of `before` to `after`: If the new target value is less than the
 * previous effective deadline, this applies until “now + new target value”. Existing promises remain (expired
 * ones are removed); the old form is adopted.
 */
export function nextTrashGuards(before: InstanceLimits, after: InstanceLimits, now = Date.now()): { days: number; until: string }[] {
  const guards = trashGuards(before, now);
  const was = effectiveTrashDays(now, before);
  const target = trashTarget(after);
  if (trashTarget(before) !== target && target < was) guards.push({ days: was, until: new Date(now + target * DAY).toISOString() });
  return guards;
}

/** ADR 0281: audit log retention – instance setting, else WERFT_AUDIT_DAYS, else 365 days */
export const serverAuditDays = () => {
  const n = Number(process.env.WERFT_AUDIT_DAYS ?? 365);
  return Number.isFinite(n) && n >= 30 ? Math.min(Math.round(n), 3650) : 365;
};
export const effectiveAuditDays = (l: InstanceLimits = current) => l.auditDays ?? serverAuditDays();
