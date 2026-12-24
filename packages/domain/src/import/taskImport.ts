/*
 * Mehrere Aufgaben auf einmal (0.63, aus KaBa 0.88): Einfügen ins Aufgabenfeld mit Rückfrage und Dialog
 * „Aufgaben importieren …“. Die Leser liefern einen Plan mit Board-Spalten; hier wird er zu Werft-Werten
 * (Kalendertage, Priorität 1–4) und den Status und Labels des Projekts zugeordnet. Browser (Vorschau) und Server
 * (verbindlich) rechnen mit denselben Funktionen.
 */
import type { StatusCategory } from '../tasks.js';
import { BULK_MAX, TASK_TITLE_MAX } from '../tasks.js';
import type { ColorValue } from '../colors.js';
import { localDateKey, looksLikeTable, parseTextImport, type ParsedImport } from './parse.js';
import type { ImportPlan } from './types.js';

/** Höchstzahl je Import – wie beim bisherigen Mehrzeilen-Einfügen */
export const TASK_IMPORT_MAX = BULK_MAX;
/** Statusnamen (wie im Status-Dialog) */
const STATUS_NAME_MAX = 60;

export interface ImportTask {
  key: string;
  /** Spalte (= Status) im Plan */
  columnKey: string;
  title: string;
  /** Klartext */
  description: string;
  labelKeys: string[];
  memberKeys: string[];
  dueDate: string | null;
  startDate: string | null;
  /** 1 = dringend … 4 = niedrig, null = keine */
  priority: number | null;
  completed: boolean;
  checklist: { text: string; done: boolean }[];
}

export interface TaskImportPlan {
  columns: { key: string; title: string }[];
  labels: { key: string; name: string; color: ColorValue }[];
  members: { key: string; name: string }[];
  tasks: ImportTask[];
}

export interface ParsedTaskImport {
  plan: TaskImportPlan;
  warnings: string[];
  /** Tabelle: erkannte Spalten („Titel ← Aufgabe“) */
  mapping?: ParsedImport['mapping'];
  source?: ParsedImport['source'];
  /** Quelle bringt eigene Spalten mit (Überschriften, Status/Bucket) */
  hasColumns: boolean;
}

/** KaBa-Priorität 0 (keine) … 4 (dringend) → Werft 1 (dringend) … 4 (niedrig) */
const priorityOf = (p: number | undefined): number | null => (p && p >= 1 && p <= 4 ? 5 - p : null);

/** Zeitpunkt aus dem Leser → Kalendertag (ganztägig: Datumsteil; mit Uhrzeit: lokaler Tag) */
function dayOf(iso: string | null, allDay: boolean | undefined): { day: string | null; hadTime: boolean } {
  if (!iso) return { day: null, hadTime: false };
  if (allDay !== false) return { day: iso.slice(0, 10), hadTime: false };
  return { day: localDateKey(new Date(iso)), hadTime: true };
}

/**
 * Bringt der Plan eigene Spalten mit? Ein Text ohne Überschriften hat nur die Ersatzspalte „Offen“ – dann
 * gehört alles in den gewählten Status, auch wenn das Projekt zufällig einen Status „Offen“ hat.
 */
function sourceHasColumns(parsed: ParsedImport): boolean {
  if (parsed.mapping?.some((m) => m.field === 'column')) return true;
  const cols = parsed.plan.columns.filter((c) => parsed.plan.cards.some((k) => k.columnKey === c.key));
  return !(cols.length <= 1 && (cols[0]?.title ?? 'Offen') === 'Offen');
}

/** Leser-Ergebnis → Werft-Plan (Termine als Tage, Priorität umgedreht, Beschreibung als Klartext) */
export function toTaskPlan(parsed: ParsedImport): ParsedTaskImport {
  const p: ImportPlan = parsed.plan;
  let times = 0;
  const tasks = p.cards
    .filter((c) => !c.archived)
    .map((c): ImportTask => {
      const due = dayOf(c.dueAt, c.allDay);
      const start = dayOf(c.startAt, c.allDay);
      if (due.hadTime || start.hadTime) times++;
      const startDate = start.day && due.day && start.day > due.day ? null : start.day;
      return {
        key: c.key,
        columnKey: c.columnKey,
        title: c.title.slice(0, TASK_TITLE_MAX),
        description: c.description,
        labelKeys: c.labelKeys,
        memberKeys: c.memberKeys,
        dueDate: due.day,
        startDate,
        priority: priorityOf(c.priority),
        completed: c.completed,
        checklist: c.checklist,
      };
    });
  const warnings = [...parsed.warnings];
  if (times) warnings.push(times === 1 ? 'Eine Uhrzeit wird nicht übernommen – Werft plant tageweise.' : `${times} Uhrzeiten werden nicht übernommen – Werft plant tageweise.`);
  return {
    plan: { columns: p.columns, labels: p.labels, members: p.members.map((m) => ({ key: m.key, name: m.name })), tasks },
    warnings,
    mapping: parsed.mapping,
    source: parsed.source,
    hasColumns: sourceHasColumns(parsed),
  };
}

/** Text aus dem Dialog (Liste oder eingefügte Tabelle) */
export function parseTaskText(text: string, now = new Date()): ParsedTaskImport {
  return toTaskPlan(parseTextImport(text, now));
}

/**
 * Eingefügter Text im Aufgabenfeld: Sind es mehrere Aufgaben? Ab zwei Aufgaben (Zeilen oder Tabellenzeilen)
 * gibt es den Plan, sonst null (dann bleibt es EINE Aufgabe wie bisher).
 */
export function pastedTasks(text: string, now = new Date()): ParsedTaskImport | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2 && !looksLikeTable(text)) return null;
  const parsed = parseTaskText(text, now);
  return parsed.plan.tasks.length >= 2 ? parsed : null;
}

/** Namen vergleichen: Groß/klein, Leerraum und Unicode-Form egal */
export const importNameKey = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Kategorie eines neuen Status aus seinem Namen (nur die üblichen Wörter; sonst offen) */
export function guessStatusCategory(name: string): StatusCategory {
  const k = importNameKey(name);
  if (/^(erledigt|fertig|abgeschlossen|done|closed|completed|complete|geschlossen|gelöst|resolved)$/.test(k)) return 'done';
  if (/^(in arbeit|in bearbeitung|läuft|in progress|doing|aktiv|active|in review|review|prüfung|in prüfung)$/.test(k)) return 'active';
  return 'open';
}

export interface TaskImportTargets {
  /** Plan-Spalte → bestehender Status oder neuer Status (Name + Kategorie) */
  statusFor: Record<string, { id: string } | { newName: string; category: StatusCategory }>;
  newStatuses: { name: string; category: StatusCategory }[];
  labelFor: Record<string, { id: string } | { newName: string; color: ColorValue }>;
  newLabels: { name: string; color: ColorValue }[];
  /** Aufgaben je Ziel – für die Vorschau (Schlüssel: Status-ID oder `neu:name`) */
  counts: { target: string; name: string; isNew: boolean; tasks: number }[];
}

/**
 * Plan → Projekt. `useSourceColumns`: Spalten des Plans per Namen den Status zuordnen, fehlende neu anlegen
 * (Kategorie aus dem Namen; nur Abgehaktes → Erledigt); sonst landen alle Aufgaben im Status `statusId` (null = erster offener Status).
 * Labels immer per Namen, fehlende neu. Erledigte Aufgaben behalten ihre Quellspalte. Höchstens eine neue Spalte
 * darf die Bedeutung „erledigt“ erhalten, sofern diese im Ziel noch nicht vergeben ist.
 */
export function matchImportTargets(
  plan: Pick<TaskImportPlan, 'columns' | 'labels' | 'tasks'>,
  project: { statuses: { id: string; name: string; category: StatusCategory }[]; labels: { id: string; name: string }[] },
  opts: { statusId: string | null; useSourceColumns: boolean },
): TaskImportTargets {
  const firstOpen = project.statuses.find((s) => s.category !== 'done') ?? project.statuses[0];
  const firstDone = project.statuses.find((s) => s.category === 'done');
  const fallback = opts.statusId ?? firstOpen?.id ?? '';
  const statusByName = new Map<string, string>();
  for (const s of project.statuses) if (!statusByName.has(importNameKey(s.name))) statusByName.set(importNameKey(s.name), s.id);
  const used = new Set(plan.tasks.map((t) => t.columnKey));
  // Spalte nur mit abgehakten Aufgaben (z. B. „Abgerechnet“) wird ein Erledigt-Status
  const allDone = new Set(plan.columns.filter((c) => used.has(c.key) && plan.tasks.every((t) => t.columnKey !== c.key || t.completed)).map((c) => c.key));
  const statusFor: TaskImportTargets['statusFor'] = {};
  const newStatuses: TaskImportTargets['newStatuses'] = [];
  for (const c of plan.columns) {
    if (!opts.useSourceColumns) {
      statusFor[c.key] = { id: fallback };
      continue;
    }
    const name = c.title.trim().slice(0, STATUS_NAME_MAX) || 'Offen';
    const hit = statusByName.get(importNameKey(name));
    if (hit) statusFor[c.key] = { id: hit };
    else {
      const suggested = allDone.has(c.key) ? 'done' : guessStatusCategory(name);
      const twin = newStatuses.find(n => importNameKey(n.name) === importNameKey(name));
      const category = twin?.category ?? (suggested === 'done' && (firstDone || newStatuses.some(n => n.category === 'done')) ? 'active' : suggested);
      statusFor[c.key] = { newName: name, category };
      if (used.has(c.key) && !newStatuses.some((n) => importNameKey(n.name) === importNameKey(name))) newStatuses.push({ name, category });
    }
  }

  const labelByName = new Map<string, string>();
  for (const l of project.labels) if (l.name.trim() && !labelByName.has(importNameKey(l.name))) labelByName.set(importNameKey(l.name), l.id);
  const usedLabels = new Set(plan.tasks.flatMap((t) => t.labelKeys));
  const labelFor: TaskImportTargets['labelFor'] = {};
  const newLabels: TaskImportTargets['newLabels'] = [];
  for (const l of plan.labels) {
    const name = l.name.trim().slice(0, 40);
    if (!name) continue;
    const hit = labelByName.get(importNameKey(name));
    if (hit) labelFor[l.key] = { id: hit };
    else {
      const twin = newLabels.find((n) => importNameKey(n.name) === importNameKey(name));
      labelFor[l.key] = { newName: twin?.name ?? name, color: twin?.color ?? l.color };
      if (!twin && usedLabels.has(l.key)) newLabels.push({ name, color: l.color });
    }
  }

  const nameOf = new Map(project.statuses.map((s) => [s.id, s.name]));
  const counts = new Map<string, TaskImportTargets['counts'][number]>();
  for (const t of plan.tasks) {
    const target = statusFor[t.columnKey] ?? { id: fallback };
    const key = 'id' in target ? target.id : `neu:${importNameKey(target.newName)}`;
    const entry = counts.get(key) ?? { target: key, name: 'id' in target ? (nameOf.get(target.id) ?? '') : target.newName, isNew: !('id' in target), tasks: 0 };
    entry.tasks++;
    counts.set(key, entry);
  }
  return { statusFor, newStatuses, labelFor, newLabels, counts: [...counts.values()] };
}
