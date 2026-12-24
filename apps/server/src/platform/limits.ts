import type { InstanceLimits } from '@werft/contracts';
import { config } from '../app/config.js';

/**
 * 0.154 (ADR 0156): wirksame Grenzen und Fristen aus EINER Quelle. Servervorgaben (Umgebung) sind harte Obergrenzen;
 * die Instanz kann nur senken. Geladen beim Start und nach jeder Änderung (pg_notify 'werft_settings').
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
 * Papierkorbfrist (0.156.1, R156-02). Zielwert = eingestellte Frist (oder Servervorgabe). Beim Verkürzen entsteht eine
 * Zusage „bisher wirksame Frist gilt bis Änderung + neue Frist“; wirksam ist das Maximum aus Zielwert und allen noch
 * laufenden Zusagen. Weitere Änderungen (auch Verlängern, Zurücksetzen, andere Einstellungen, Neustart) beenden keine
 * Zusage vorzeitig – sie können höchstens eine neue hinzufügen.
 */
const DAY = 86_400_000;
export const trashTarget = (l: InstanceLimits = current) => l.trashDays ?? config.trashDays;

/** laufende Zusagen (inkl. Altform), nach Ablauf sortiert */
export function trashGuards(l: InstanceLimits = current, now = Date.now()): { days: number; until: string }[] {
  const all = [...(l.trashGuards ?? [])];
  // Altform aus 0.154: vorige Frist bis Änderung + damaliger Zielwert
  if (l.trashPrevDays && l.trashChangedAt) all.push({ days: l.trashPrevDays, until: new Date(Date.parse(l.trashChangedAt) + trashTarget(l) * DAY).toISOString() });
  return all.filter((g) => Number.isFinite(Date.parse(g.until)) && now < Date.parse(g.until)).sort((a, b) => a.until.localeCompare(b.until));
}

export function effectiveTrashDays(now = Date.now(), l: InstanceLimits = current): number {
  return Math.max(trashTarget(l), ...trashGuards(l, now).map((g) => g.days));
}

/**
 * Neue Zusagen nach einer Änderung von `before` zu `after`: Ist der neue Zielwert kleiner als die bisher wirksame Frist,
 * gilt diese bis „jetzt + neuer Zielwert“. Bestehende Zusagen bleiben (abgelaufene fallen weg); die Altform wird übernommen.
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
