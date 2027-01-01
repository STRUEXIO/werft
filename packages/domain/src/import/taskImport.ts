/*
 * Multiple tasks at once (0.63, from KaBa 0.88): Insert into the task field with query and dialogue “Import
 * tasks...”. The readers provide a plan with board columns; here it is assigned to Werft values (calendar days,
 * priority 1–4) and the statuses and labels of the project. Browser (preview) and server (mandatory) expect the
 * same functions.
 */
import type { StatusCategory } from '../tasks.js';
import { BULK_MAX, TASK_TITLE_MAX } from '../tasks.js';
import type { ColorValue } from '../colors.js';
import { localDateKey, looksLikeTable, parseTextImport, type ImportCalendar, type ParsedImport } from './parse.js';
import type { ImportPlan } from './types.js';

/** Maximum number per import – as with the previous multiline insertion */
export const TASK_IMPORT_MAX = BULK_MAX;
/** Status Names (as in the Status Dialogue) */
const STATUS_NAME_MAX = 60;

export interface ImportTask {
  key: string;
  externalId?: string;
  parentKey?: string;
  dependsOn?: string[];
  /** Column (= Status) in the plan */
  columnKey: string;
  title: string;
  /** Plain text */
  description: string;
  labelKeys: string[];
  memberKeys: string[];
  dueDate: string | null;
  startDate: string | null;
  /** 1 = urgent... 4 = low, zero = none */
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
  rows?: ParsedImport['rows'];
  /** Table: recognized columns (“Title”) */
  mapping?: ParsedImport['mapping'];
  source?: ParsedImport['source'];
  /** Source brings its own columns (headings, status/bucket) */
  hasColumns: boolean;
}

/** KaBa priority 0 (none)... 4 (urgent) → Werft 1 (urgent)... 4 (low) */
const priorityOf = (p: number | undefined): number | null => (p && p >= 1 && p <= 4 ? 5 - p : null);

/** Time from the reader → calendar day (full day: part of the date; with time: local day) */
function dayOf(iso: string | null, allDay: boolean | undefined): { day: string | null; hadTime: boolean } {
  if (!iso) return { day: null, hadTime: false };
  if (allDay !== false) return { day: iso.slice(0, 10), hadTime: false };
  return { day: localDateKey(new Date(iso)), hadTime: true };
}

/**
 * Does the plan bring its own columns? A text without headings has only the replacement column “Open” – then
 * everything belongs in the selected status, even if the project randomly has a status “Open”.
 */
function sourceHasColumns(parsed: ParsedImport): boolean {
  if (parsed.mapping?.some((m) => m.field === 'column')) return true;
  const cols = parsed.plan.columns.filter((c) => parsed.plan.cards.some((k) => k.columnKey === c.key));
  return !(cols.length <= 1 && (cols[0]?.title ?? 'Offen') === 'Offen');
}

/** Reader Result → Werft Plan (dates as days, priority reversed, description as plain text) */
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
        externalId: c.externalId,
        parentKey: c.parentKey,
        dependsOn: c.dependsOn,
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
    rows: parsed.rows,
    mapping: parsed.mapping,
    source: parsed.source,
    hasColumns: sourceHasColumns(parsed),
  };
}

/** Text from the dialog (list or inserted table) */
export function parseTaskText(text: string, now = new Date(), calendar?: ImportCalendar): ParsedTaskImport {
  return toTaskPlan(parseTextImport(text, now, calendar));
}

/**
 * Inserted text in the task field: Is it several tasks? From two tasks (lines or table lines) there is the
 * plan, otherwise zero (then it remains) one task as before.
 */
export function pastedTasks(text: string, now = new Date(), calendar?: ImportCalendar): ParsedTaskImport | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2 && !looksLikeTable(text)) return null;
  const parsed = parseTaskText(text, now, calendar);
  return parsed.plan.tasks.length >= 2 ? parsed : null;
}

/** Compare names: Large/small, empty space and Unicode form no matter */
export const importNameKey = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Category of a new status from its name (only the usual words; otherwise open) */
export function guessStatusCategory(name: string): StatusCategory {
  const k = importNameKey(name);
  if (/^(erledigt|fertig|abgeschlossen|done|closed|completed|complete|geschlossen|gelöst|resolved)$/.test(k)) return 'done';
  if (/^(in arbeit|in bearbeitung|läuft|in progress|doing|aktiv|active|in review|review|prüfung|in prüfung)$/.test(k)) return 'active';
  return 'open';
}

export interface TaskImportTargets {
  /** Plan column → Existing status or new status (name + category) */
  statusFor: Record<string, { id: string } | { newName: string; category: StatusCategory }>;
  newStatuses: { name: string; category: StatusCategory }[];
  labelFor: Record<string, { id: string } | { newName: string; color: ColorValue }>;
  newLabels: { name: string; color: ColorValue }[];
  /** Tasks per goal – for preview (key: Status ID or `neu:name`) */
  counts: { target: string; name: string; isNew: boolean; tasks: number }[];
}

/**
 * Plan → Project. `useSourceColumns`: Assign status to columns of the plan by name, recreate missing ones
 * (category from the name; only checked-out → done); otherwise, all tasks will end up in status `statusId`
 * (zero = first open status). Labels always by name, missing new ones. Tasks completed will keep their source
 * column.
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
  // Column only with ticked-off tasks (e.g. “billed”) will have a completed status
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
