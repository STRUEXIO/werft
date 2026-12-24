import { eq } from 'drizzle-orm';
import { DEFAULT_HOLIDAY_REGION, holidayCheck, type HolidayRegion } from '@werft/domain';
import { config } from '../../app/config.js';
import { db, schema } from '../../platform/db/index.js';

/**
 * Kalender der Arbeitsgruppe (ADR 0102): Zeitzone (Vorgabe für Termine) und Feiertage für Werktage – überall, wo
 * „Werktage“ gerechnet werden (Stichtage, Regeln, Erinnerungen). Kurz zwischengespeichert; Ändern verwirft den Eintrag.
 */
export interface WorkCalendar {
  zone: string;
  region: HolidayRegion;
  isHoliday: (day: string) => boolean;
}
const cache = new Map<string, { at: number; cal: WorkCalendar }>();
const TTL = 60_000;

export function forgetCalendar(workspaceId: string) {
  cache.delete(workspaceId);
}

export async function calendarOf(workspaceId: string): Promise<WorkCalendar> {
  const hit = cache.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL) return hit.cal;
  const [w] = await db.select({ settings: schema.workspace.settings }).from(schema.workspace).where(eq(schema.workspace.id, workspaceId));
  const region = w?.settings?.holidays ?? DEFAULT_HOLIDAY_REGION;
  const cal = { zone: w?.settings?.timeZone ?? config.timeZone, region, isHoliday: holidayCheck(region) };
  cache.set(workspaceId, { at: Date.now(), cal });
  return cal;
}

/** Kalender über das Projekt (für Dienste, die nur die Projekt-ID kennen) */
export async function calendarOfProject(projectId: string): Promise<WorkCalendar> {
  const [p] = await db.select({ w: schema.project.workspaceId }).from(schema.project).where(eq(schema.project.id, projectId));
  return calendarOf(p?.w ?? '00000000-0000-4000-8000-000000000000');
}
