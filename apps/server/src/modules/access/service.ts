import { and, eq, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { isGuestOptIn, isScopeTool, MATERIAL_TOOLS, type GuestAccess, type GuestTool, type ScopeTool } from '@werft/domain';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';

/**
 * Zugriffsbereich (Paket P15, ADR 0018): was eine Person in einem Projekt sieht. Eine Stelle für alle Wege –
 * Abfragen, Live-Ereignisse, Suche, Zähler, Benachrichtigungen, Exporte und gemeinsames Schreiben.
 *
 * Regeln:
 * - Die Projektleitung sieht alles – außer privaten Bereichen anderer (ADR 0210).
 * - Ein privater Bereich ist nur für die Person sichtbar, der er gehört – keine Leitung, kein Admin, kein Gast.
 * - Ein Bereich „nur fürs Team“ ist sichtbar für sein Team und die Teams der übergeordneten Bereiche (die ihn
 *   ohnehin verwalten). Unterbereiche eines verborgenen Bereichs sind mit verborgen.
 * - Inhalte tragen `area_id` (null = „Allgemein“); Projektstruktur (Status, Etiketten, Mitglieder) sieht jede/r.
 */

type Q = Tx | typeof db;

export interface Access {
  /** sieht alles (Projektleitung oder Projekt ohne verborgene Bereiche) */
  full: boolean;
  /** sieht „Allgemein“ und projektweite Inhalte (Chat) */
  general: boolean;
  /** sichtbare Bereiche (nur bei `full = false` maßgeblich) */
  areas: ReadonlySet<string>;
  sees(areaId: string | null | undefined): boolean;
  /** nur für Gäste: Stufe (Ansehen / Kommentieren / Ausführen / Bearbeiten) */
  guest?: GuestAccess;
  /** ADR 0063: Stufe eines eingeschränkten Mitglieds (fehlt = Bearbeiten) */
  stage?: GuestAccess;
  /**
   * ADR 0063: „Material des Bereichs“ aus – `sees`/`areas` gelten dann für Material (Dateien, Notizen, Gespräche,
   * Chat: nichts), `structure` für Listen, Abschnitte, Bereiche und Aufgaben der Freigabe.
   */
  structure?: { general: boolean; areas: ReadonlySet<string>; sees(areaId: string | null | undefined): boolean };
  /**
   * P21: Aufgaben-genaue Sicht (nur Gäste). Fehlt sie, gilt für Aufgaben der Bereich. Sonst sieht die Person Aufgaben
   * aus sichtbaren Bereichen nur, wenn `byArea`, und zusätzlich genau die in `ids` (samt Unteraufgaben).
   */
  tasks?: TaskScope;
  /** P21/ADR 0063: nur eigene Aufgaben (zugewiesen, freigegeben, ggf. selbst angelegt) */
  onlyAssigned?: boolean;
  ownCreated?: boolean;
  /** P21: Vorschau „Als Gast ansehen“ der Projektleitung – nur lesen */
  preview?: boolean;
  /** ADR 0063: „Material des Bereichs“ aus (nur Anzeige; gesperrt wird über `sees`) */
  material?: false;
  /** W09: Ende des Gastzugangs (nur Anzeige für den Gast – gesperrt wird beim Zugriffsentscheid) */
  until?: string | null;
  /**
   * ADR 0113: Vorgänge im Eingang nur, wenn sie dieser Person (User-ID) zugewiesen sind – zusätzlich zu Bereich und
   * Stufe. Gilt für Liste, Zähler, Detail, Anhänge, Verknüpfungen, Hinweise und Verlauf; Live-Ereignisse des Eingangs
   * bekommt die Person nicht (Liste lädt beim Öffnen neu).
   */
  intakeOwner?: string;
  /**
   * ADR 0235/0236: Gäste und Mitglieder mit Zugangsprofil – freigegebene Werkzeuge (fehlt = alle). Verborgene Werkzeuge sind über ihre Wege nicht
   * erreichbar (404, `toolOfPath`/`toolOfKind`); in übergreifenden Wegen (Suche, Mein Tag, Verlauf, Zusammenhänge …)
   * filtert `toolAccess` die Inhalte dieser Werkzeuge heraus. Ohne Material-Werkzeug gilt zusätzlich „Material aus“.
   */
  tools?: ReadonlySet<ScopeTool>;
}

export interface TaskScope {
  byArea: boolean;
  ids: ReadonlySet<string>;
}

/** ADR 0063: Stufe einer Person im Projekt (Gast oder eingeschränktes Mitglied); ohne Einschränkung „Bearbeiten“ */
export function stageOf(access: Pick<Access, 'guest' | 'stage'> | undefined | null): GuestAccess {
  return access?.guest ?? access?.stage ?? 'edit';
}

/** ADR 0063: Sicht auf Struktur (Listen, Abschnitte, Bereiche) – bei „Material aus“ weiter als die Material-Sicht */
export function seesStructure(access: Access | undefined, areaId: string | null | undefined): boolean {
  if (!access) return true;
  return access.structure ? access.structure.sees(areaId) : access.sees(areaId);
}

/** Zugangsprofil (Gast oder Mitglied) aus der Projektmitgliedschaft */
interface Profile {
  only: boolean;
  created: boolean;
  material: boolean;
}

export const FULL_ACCESS: Access = Object.freeze({ full: true, general: true, areas: new Set<string>(), sees: () => true });

/* ---------- ADR 0235: Werkzeuge für Gäste und Projektlinks ---------- */

/** Gespeicherte Werkzeugauswahl als Menge; null/fehlend = alle */
function toolSet(tools: readonly string[] | null | undefined): ReadonlySet<ScopeTool> | undefined {
  return tools ? new Set(tools.filter(isScopeTool)) : undefined;
}
const hasMaterial = (tools: ReadonlySet<ScopeTool> | undefined) => !tools || MATERIAL_TOOLS.some((x) => tools.has(x));

/**
 * ADR 0237: Daten eines Datenwerkzeugs (Eingang, Budget, Einsatzplanung) – Leitung und Mitglieder mit „Bearbeiten“, sofern
 * nicht im Zugangsprofil abgewählt; Gäste nur, wenn ausdrücklich freigegeben (dann nur lesen – die Gast-Schreibliste
 * kennt keine Wege dieser Werkzeuge).
 */
export function seesData(access: Pick<Access, 'guest' | 'stage' | 'tools'> | undefined | null, tool: 'intake' | 'budget' | 'resources'): boolean {
  if (access?.guest) return !!access.tools?.has(tool);
  return seesTool(access, tool) && stageOf(access) === 'edit';
}

/** Sieht die Person dieses Werkzeug? (Werkzeuge außerhalb der Auswahl – Aufgaben … – regeln andere Prüfungen) */
export function seesTool(access: Pick<Access, 'tools' | 'guest'> | undefined | null, tool: string): boolean {
  // ADR 0237: Datenwerkzeuge sehen Gäste nur, wenn ausdrücklich freigegeben
  if (access?.guest && isGuestOptIn(tool)) return !!access.tools?.has(tool as ScopeTool);
  return !access?.tools || !isScopeTool(tool) || access.tools.has(tool);
}

/** Zugriff für Inhalte eines Werkzeugs: ist es verborgen, sieht die Person darin nichts (gleiche Form wie Bereichsfilter) */
export function toolAccess(access: Access, tool: ScopeTool): Access;
export function toolAccess(access: Access | undefined, tool: ScopeTool): Access | undefined;
export function toolAccess(access: Access | undefined, tool: ScopeTool): Access | undefined {
  if (!access || seesTool(access, tool)) return access;
  return { full: false, general: false, areas: new Set(), sees: () => false, tasks: { byArea: false, ids: new Set() }, ...(access.guest ? { guest: access.guest } : {}), ...(access.stage ? { stage: access.stage } : {}), ...(access.preview ? { preview: true } : {}), tools: access.tools };
}

/** Wie `toolAccess`, für die Zugriffe mehrerer Projekte (Suche, Mein Tag, Hinweise) */
export function toolMap(restricted: Map<string, Access>, tool: ScopeTool): Map<string, Access> {
  if (![...restricted.values()].some((a) => !seesTool(a, tool))) return restricted;
  return new Map([...restricted].map(([id, a]) => [id, toolAccess(a, tool)]));
}

/** Werkzeug eines Inhalts (für Inhalte, die zu einem wählbaren Werkzeug gehören) */
const KIND_TOOL: Partial<Record<EntityKind, ScopeTool>> = { page: 'docs', pageComment: 'docs', docAsset: 'docs', file: 'files', folder: 'files', inspection: 'files', runsheet: 'events', plan: 'plans', topic: 'talk', post: 'talk', message: 'talk', journal: 'journal', event: 'events', goal: 'goals', risk: 'goals' };
export function toolOfKind(kind: EntityKind | string): ScopeTool | undefined {
  return KIND_TOOL[kind as EntityKind];
}

/**
 * Werkzeug einer Anfrage (Pfad unter /api). Wege der Aufgaben, die Inhalte eines Werkzeugs nur auflisten
 * (`/tasks/:id/files` …), stehen nicht hier – sie filtern mit `toolAccess`.
 */
const P = '/api/projects/[0-9a-f-]{36}/';
const TOOL_PATHS: [ScopeTool, RegExp][] = [
  ['docs', new RegExp(`^(${P}(docs-home|pages)(/|$)|/api/(pages|page-comments|doc-assets)/)`)],
  ['files', new RegExp(`^(${P}(files|folders|file-tags|file-views|inspections)(/|$)|/api/(files|folders|inspections)/)`)],
  ['talk', new RegExp(`^(${P}(chat|talk|talk-attachments|topics)(/|$)|/api/(talk-attachments|talk-messages|talk-posts|topics)/)`)],
  ['journal', new RegExp(`^(${P}journal(/|$)|/api/journal/)`)],
  ['events', new RegExp(`^(${P}(events|runsheets)(/|$)|/api/(events|runsheets)/)`)],
  ['approvals', new RegExp(`^${P}(register|decisions)(/|$)`)],
  ['polls', new RegExp(`^${P}polls(/|$)`)],
  ['plans', new RegExp(`^${P}plans(/|$)`)],
  ['overview', new RegExp(`^${P}(overview|statistics)(/|$)`)],
  // ADR 0236: nur für Mitglieder wählbar (Gäste sehen beides ohnehin nie)
  ['goals', new RegExp(`^${P}(goals|risks)(/|$)`)],
  // ADR 0237: Datenwerkzeuge (Gäste zusätzlich nur ausdrücklich – prüfen die Module mit `seesData`/`seesPeople`)
  ['intake', new RegExp(`^(${P}(intake|forms)(/|$)|/api/(intake|intake-attachments|forms)/)`)],
  ['budget', new RegExp(`^${P}budget(/|$)`)],
  ['people', new RegExp(`^${P}(people|registrations|task-contacts)(/|$)`)],
  ['resources', new RegExp(`^${P}(resources|bookings|shifts|materials)(/|$)`)],
  ['time', new RegExp(`^${P}(time|time-costs|time-rates|time-reports|time-submit|timer)(/|$)`)],
];
/** Ausnahmen: Bilder und Anhänge für Aufgaben (Titelbild-Wahl) filtern selbst mit `toolAccess` */
const SOFT_PATHS = new RegExp(`^${P}files/images$`);
export function toolOfPath(path: string): ScopeTool | undefined {
  if (SOFT_PATHS.test(path)) return undefined;
  return TOOL_PATHS.find(([, re]) => re.test(path))?.[0];
}

/** Ereignisse eines Werkzeugs (Verlauf, Live) */
const TOOL_EVENTS: Partial<Record<ScopeTool, string[]>> = { docs: ['page.'], files: ['file.', 'folder.', 'tags.'], talk: ['talk.'], journal: ['journal.'], events: ['event.'], polls: ['poll.'], plans: ['floorplan.'], goals: ['goal.', 'risk.'], time: ['time.'], people: ['people.'] };
/** ADR 0064/0082/0083/0237: Ereignisse der Datenwerkzeuge – nur, wer deren Daten sieht */
const DATA_EVENTS: [tool: 'intake' | 'budget' | 'resources', prefixes: string[]][] = [
  ['intake', ['intake.', 'automation.']],
  ['budget', ['budget.']],
  ['resources', ['resource.', 'shift.', 'material.']],
];
const hiddenData = (access: Access) => DATA_EVENTS.filter(([tool]) => !seesData(access, tool)).flatMap(([, p]) => p);
function hiddenEventPrefixes(access: Access | undefined): string[] {
  if (!access?.tools) return [];
  return (Object.entries(TOOL_EVENTS) as [ScopeTool, string[]][]).filter(([tool]) => !access.tools!.has(tool)).flatMap(([, p]) => p);
}

function limited(general: boolean, areas: Set<string>, guest?: GuestAccess): Access {
  return { full: false, general, areas, sees: (id) => (id ? areas.has(id) : general), ...(guest ? { guest } : {}) };
}

interface AreaRow {
  id: string;
  parentId: string | null;
  visibility: string;
  /** ADR 0210: fehlt die Angabe, gilt ein privater Bereich als fremd (verborgen) */
  ownerId?: string | null;
}

/** ADR 0210: privater Bereich, der nicht dieser Person gehört (ohne Person: jeder private) */
const foreignPrivate = (r: AreaRow, userId?: string) => r.visibility === 'private' && (!userId || !r.ownerId || r.ownerId !== userId);

/** Kette vom Bereich bis zur obersten Ebene (inklusive) */
function chainOf(byId: Map<string, AreaRow>, id: string): string[] {
  const out: string[] = [];
  let cur = byId.get(id);
  while (cur && out.length < 10) {
    out.push(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/**
 * Reine Berechnung (testbar): welche Bereiche sieht ein Mitglied mit diesen Teams? Private Bereiche (ADR 0210) nur
 * mit passender `userId`; ohne `userId` (Gäste, öffentliche Prüfungen) ist jeder private Bereich verborgen.
 */
export function visibleAreas(rows: AreaRow[], teams: ReadonlySet<string>, userId?: string): Set<string> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Set<string>();
  for (const r of rows) {
    const chain = chainOf(byId, r.id);
    const ok = chain.every((y, i) => {
      const a = byId.get(y)!;
      if (a.visibility === 'private') return !foreignPrivate(a, userId);
      return a.visibility !== 'team' || chain.slice(i).some((z) => teams.has(z));
    });
    if (ok) out.add(r.id);
  }
  return out;
}

const areaRows = (q: Q, projectId: string): Promise<AreaRow[]> =>
  q.select({ id: schema.area.id, parentId: schema.area.parentId, visibility: schema.area.visibility, ownerId: schema.area.ownerId }).from(schema.area).where(eq(schema.area.projectId, projectId));

/**
 * ADR 0214: Sicht eines Journal-Links ohne Konto – nur Bereiche, die weder „nur fürs Team“ noch privat sind (samt
 * aller Vorfahren). `root` = Bereich des Links mit Unterbereichen; ohne `root` das ganze Projekt samt „Allgemein“.
 */
export async function publicAccess(q: Q, projectId: string, root: string | null): Promise<Access> {
  const rows = await areaRows(q, projectId);
  const open = visibleAreas(rows, new Set());
  if (!root) return limited(true, open);
  const inside = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) if (r.parentId && inside.has(r.parentId) && !inside.has(r.id)) (inside.add(r.id), (grew = true));
  }
  return limited(false, new Set([...inside].filter((id) => open.has(id))));
}

/** ADR 0214: Sieht `access` alles, was `pub` zeigt? (Wer teilt, darf nicht mehr freigeben, als er selbst sieht.) */
export function covers(access: Access | undefined, pub: Access): boolean {
  if (!access || access.full) return true;
  if (pub.general && !access.sees(null)) return false;
  return [...pub.areas].every((id) => access.sees(id));
}

/** ADR 0210: Projektleitung – alles außer fremden privaten Bereichen */
async function leadAccess(q: Q, projectId: string, userId: string): Promise<Access> {
  const rows = await areaRows(q, projectId);
  if (!rows.some((r) => foreignPrivate(r, userId))) return FULL_ACCESS;
  const all = new Set(rows.map((r) => r.id));
  return limited(true, visibleAreas(rows, all, userId));
}

/** Zugriff einer Person im Projekt; `role` aus der Projektmitgliedschaft */
export async function accessFor(q: Q, projectId: string, userId: string, role: string): Promise<Access> {
  if (role === 'lead') return leadAccess(q, projectId, userId);
  if (role === 'guest') return guestAccessFor(q, projectId, userId);
  const base = await memberAreaAccess(q, projectId, userId);
  // ADR 0063: Zugangsprofil eines Mitglieds (Stufe, nur eigene Aufgaben, Material)
  const [pm] = await q
    .select({ stage: schema.projectMember.guestAccess, only: schema.projectMember.guestOnlyAssigned, created: schema.projectMember.scopeCreated, material: schema.projectMember.scopeMaterial, intake: schema.projectMember.scopeIntake, tools: schema.projectMember.guestTools })
    .from(schema.projectMember)
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  const owner = pm?.intake === 'assigned' ? { intakeOwner: userId } : {};
  // ADR 0236: Werkzeugauswahl im Zugangsprofil – ohne Material-Werkzeug zusätzlich „Material aus“
  const tools = toolSet(pm?.tools);
  const withTools = tools ? { tools } : {};
  const material = !!pm && pm.material && hasMaterial(tools);
  if (!pm || (!pm.stage && !pm.only && material)) return { ...base, ...(pm?.intake === 'assigned' ? owner : {}), ...withTools };
  const scoped = await withTaskScope(q, projectId, userId, base, { only: pm.only, created: pm.created, material }, false);
  return pm.stage && pm.stage !== 'edit' ? { ...scoped, stage: pm.stage, ...owner, ...withTools } : { ...scoped, ...owner, ...withTools };
}

async function memberAreaAccess(q: Q, projectId: string, userId: string): Promise<Access> {
  // schneller Weg: ohne Bereiche „nur fürs Team“ und fremde private Bereiche gibt es nichts zu verbergen
  const [team] = await q
    .select({ id: schema.area.id })
    .from(schema.area)
    .where(
      and(
        eq(schema.area.projectId, projectId),
        or(eq(schema.area.visibility, 'team'), and(eq(schema.area.visibility, 'private'), sql`${schema.area.ownerId} is distinct from ${userId}`)),
      ),
    )
    .limit(1);
  if (!team) return FULL_ACCESS;
  const rows = await areaRows(q, projectId);
  const teams = new Set(
    (
      await q
        .select({ areaId: schema.areaMember.areaId })
        .from(schema.areaMember)
        .where(and(eq(schema.areaMember.projectId, projectId), eq(schema.areaMember.userId, userId)))
    ).map((r) => r.areaId),
  );
  return limited(true, visibleAreas(rows, teams, userId));
}

/**
 * Gäste: freigegeben ist das ganze Projekt oder einzelne Bereiche samt Unterbereichen. Bereiche „nur fürs Team“
 * bleiben auch innerhalb der Freigabe verborgen (Gäste sind in keinem Team).
 */
async function guestAccessFor(q: Q, projectId: string, userId: string): Promise<Access> {
  const base = await guestAreaAccess(q, projectId, userId);
  const [pm] = await q
    .select({ until: schema.projectMember.guestUntil, only: schema.projectMember.guestOnlyAssigned, created: schema.projectMember.scopeCreated, material: schema.projectMember.scopeMaterial, tools: schema.projectMember.guestTools })
    .from(schema.projectMember)
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  const tools = toolSet(pm?.tools);
  const profile = { only: pm?.only === true, created: pm?.created === true, material: pm?.material !== false && hasMaterial(tools) };
  return { ...(await withTaskScope(q, projectId, userId, base, profile, true)), until: pm?.until ?? null, ...(tools ? { tools } : {}) };
}

/**
 * P21/ADR 0063: Aufgaben-Freigaben, „nur eigene Aufgaben“ und „Material des Bereichs“. Freigegebene Aufgaben gelten
 * über Bereiche hinweg (nie aus Bereichen „nur fürs Team“, außer das Mitglied sieht sie über sein Team); „nur eigene“
 * schränkt die Bereichs-Sicht auf zugewiesene (und wahlweise selbst angelegte) Aufgaben ein. „Material aus“ verbirgt
 * Dateien, Notizen, Gespräche und Chat; Listen/Abschnitte/Bereiche bleiben über `structure` sichtbar.
 */
async function withTaskScope(q: Q, projectId: string, userId: string, base: Access, profile: Profile, guest: boolean): Promise<Access> {
  const granted = (
    await q
      .select({ id: schema.taskGrant.taskId })
      .from(schema.taskGrant)
      .where(and(eq(schema.taskGrant.projectId, projectId), eq(schema.taskGrant.userId, userId)))
  ).map((r) => r.id);
  const only = profile.only;
  if (!only && !granted.length && profile.material) return base;
  const rows = await areaRows(q, projectId);
  // Was die Person an Bereichen überhaupt sieht (Gäste: nie „nur fürs Team“; Mitglieder: über ihre Teams)
  const open = guest ? visibleAreas(rows, new Set()) : base.full ? new Set(rows.map((r) => r.id)) : new Set(base.areas);
  const ids = new Set<string>();
  if (granted.length) {
    for (const t of await q.select({ id: schema.task.id, areaId: schema.task.areaId }).from(schema.task).where(inArray(schema.task.id, granted))) {
      if (!t.areaId || open.has(t.areaId)) ids.add(t.id);
    }
  }
  if (only) {
    const mine = sql`exists (select 1 from ${schema.taskAssignee} a where a.task_id = ${schema.task.id} and a.user_id = ${userId})`;
    const own = await q
      .select({ id: schema.task.id, areaId: schema.task.areaId })
      .from(schema.task)
      .where(and(eq(schema.task.projectId, projectId), profile.created ? or(eq(schema.task.createdBy, userId), mine) : mine));
    for (const t of own) if (base.sees(t.areaId)) ids.add(t.id);
  }
  // Unteraufgaben gehören zu ihrer Aufgabe
  if (ids.size) {
    for (const t of await q.select({ id: schema.task.id }).from(schema.task).where(and(eq(schema.task.projectId, projectId), inArray(schema.task.parentId, [...ids])))) ids.add(t.id);
  }
  const areas = base.full ? open : base.areas;
  const sees = base.full ? (id: string | null | undefined) => (id ? open.has(id) : true) : base.sees;
  const scope = { tasks: { byArea: !only, ids }, onlyAssigned: only, ...(only ? { ownCreated: profile.created } : {}) };
  if (profile.material) return { full: false, general: base.general, areas, sees, guest: base.guest, ...scope };
  // Material aus: Material-Sicht leer, Struktur und Aufgaben über `structure`
  return { full: false, general: false, areas: new Set(), sees: () => false, guest: base.guest, structure: { general: base.general, areas, sees }, ...scope, material: false } as Access;
}

async function guestAreaAccess(q: Q, projectId: string, userId: string): Promise<Access> {
  const [pm] = await q
    .select({ access: schema.projectMember.guestAccess, whole: schema.projectMember.guestWhole })
    .from(schema.projectMember)
    .where(and(eq(schema.projectMember.projectId, projectId), eq(schema.projectMember.userId, userId)));
  const level = pm?.access ?? 'view';
  const rows = await areaRows(q, projectId);
  const open = visibleAreas(rows, new Set());
  if (pm?.whole) {
    if (open.size === rows.length) return { ...FULL_ACCESS, guest: level };
    return limited(true, open, level);
  }
  const granted = new Set(
    (
      await q
        .select({ areaId: schema.projectGrant.areaId })
        .from(schema.projectGrant)
        .where(and(eq(schema.projectGrant.projectId, projectId), eq(schema.projectGrant.userId, userId)))
    ).map((r) => r.areaId),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const areas = new Set<string>();
  for (const r of rows) if (open.has(r.id) && chainOf(byId, r.id).some((a) => granted.has(a))) areas.add(r.id);
  return limited(false, areas, level);
}

/**
 * W09: Vorschau „So sieht diese Person das Projekt“ VOR dem Einladen – dieselbe Rechnung wie für einen echten Gast
 * (Bereiche „nur fürs Team“ bleiben verborgen), nur mit dem geplanten Umfang statt gespeicherter Freigaben.
 */
export async function hypotheticalGuestAccess(q: Q, projectId: string, s: { access: GuestAccess; whole: boolean; areaIds: string[]; tools?: readonly string[] | null }): Promise<Access> {
  const base = await hypotheticalAreas(q, projectId, s);
  const tools = toolSet(s.tools);
  if (!tools) return base;
  // ADR 0235: ohne Material-Werkzeug wie „Material aus“ – Struktur und Aufgaben bleiben über `structure`
  if (!hasMaterial(tools)) return { full: false, general: false, areas: new Set(), sees: () => false, guest: base.guest, structure: { general: base.general, areas: base.full ? new Set() : base.areas, sees: base.sees }, tasks: { byArea: true, ids: new Set() }, material: false, tools } as Access;
  return { ...base, tools };
}

async function hypotheticalAreas(q: Q, projectId: string, s: { access: GuestAccess; whole: boolean; areaIds: string[] }): Promise<Access> {
  const rows = await areaRows(q, projectId);
  const open = visibleAreas(rows, new Set());
  if (s.whole) {
    if (open.size === rows.length) return { ...FULL_ACCESS, guest: s.access };
    return limited(true, open, s.access);
  }
  const granted = new Set(s.areaIds);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const areas = new Set<string>();
  for (const r of rows) if (open.has(r.id) && chainOf(byId, r.id).some((a) => granted.has(a))) areas.add(r.id);
  return limited(false, areas, s.access);
}

/**
 * Eingeschränkte Projekte einer Person (Suche, Mein Tag, Eingang): nur Projekte, in denen sie nicht alles sieht.
 * Alle anderen Projekte gelten als volle Sicht.
 */
export async function restrictedProjects(q: Q, userId: string): Promise<Map<string, Access>> {
  const rows = await q
    .selectDistinct({ projectId: schema.projectMember.projectId, role: schema.projectMember.role })
    .from(schema.projectMember)
    .leftJoin(
      schema.area,
      and(
        eq(schema.area.projectId, schema.projectMember.projectId),
        // ADR 0210: fremde private Bereiche schränken auch die Projektleitung ein
        or(eq(schema.area.visibility, 'team'), and(eq(schema.area.visibility, 'private'), sql`${schema.area.ownerId} is distinct from ${userId}`)),
      ),
    )
    .where(
      and(
        eq(schema.projectMember.userId, userId),
        or(
          isNotNull(schema.area.id),
          eq(schema.projectMember.role, 'guest'),
          // ADR 0063: Mitglieder mit Zugangsprofil
          isNotNull(schema.projectMember.guestAccess),
          eq(schema.projectMember.guestOnlyAssigned, true),
          eq(schema.projectMember.scopeMaterial, false),
          isNotNull(schema.projectMember.scopeIntake),
          // ADR 0236: Werkzeugauswahl
          isNotNull(schema.projectMember.guestTools),
          sql`exists (select 1 from ${schema.taskGrant} g where g.project_id = ${schema.projectMember.projectId} and g.user_id = ${userId})`,
        ),
      ),
    );
  const out = new Map<string, Access>();
  for (const r of rows) {
    const a = await accessFor(q, r.projectId, userId, r.role);
    if (!a.full || a.stage || a.intakeOwner || a.tools) out.set(r.projectId, a);
  }
  return out;
}

/** SQL-Bedingung „Bereich sichtbar“ für eine `area_id`-Spalte; undefined = keine Einschränkung */
export function areaCondition(access: Access, column: AnyPgColumn | SQL): SQL | undefined {
  if (access.full) return undefined;
  const ids = [...access.areas];
  const col = column as AnyPgColumn;
  const parts = [access.general ? isNull(col) : undefined, ids.length ? inArray(col, ids) : undefined].filter((x): x is SQL => !!x);
  if (!parts.length) return sql`false`;
  return parts.length === 1 ? parts[0] : or(...parts);
}

/** Bedingung über mehrere Projekte: uneingeschränkte frei, eingeschränkte nur in sichtbaren Bereichen */
export function crossCondition(restricted: Map<string, Access>, projectCol: AnyPgColumn, areaCol: AnyPgColumn | SQL): SQL | undefined {
  if (!restricted.size) return undefined;
  const parts: SQL[] = [notInArray(projectCol, [...restricted.keys()])];
  for (const [id, a] of restricted) parts.push(and(eq(projectCol, id), areaCondition(a, areaCol))!);
  return or(...parts);
}

/**
 * P21: SQL-Bedingung „Aufgabe sichtbar“ – ohne Aufgaben-Sicht wie `areaCondition`, sonst Bereich (falls `byArea`)
 * oder ausdrücklich sichtbare Aufgabe. Spalten wählbar (Aufgabe, Ereignis, Benachrichtigung).
 */
export function taskCondition(access: Access, idCol: AnyPgColumn = schema.task.id, areaCol: AnyPgColumn | SQL = schema.task.areaId): SQL | undefined {
  if (!access.tasks) return areaCondition(access, areaCol);
  const parts: SQL[] = [];
  if (access.tasks.byArea) {
    const c = areaCondition(access.structure ? { ...access, ...access.structure, full: false } : access, areaCol);
    if (c === undefined) return undefined;
    parts.push(c);
  }
  if (access.tasks.ids.size) parts.push(inArray(idCol, [...access.tasks.ids]));
  if (!parts.length) return sql`false`;
  return parts.length === 1 ? parts[0] : or(...parts);
}

/** Sieht die Person diese Aufgabe? (JS-Gegenstück zu `taskCondition`) */
export function seesTask(access: Access | undefined, t: { id: string; areaId: string | null }): boolean {
  if (!access) return true;
  if (!access.tasks) return access.sees(t.areaId);
  return (access.tasks.byArea && seesStructure(access, t.areaId)) || access.tasks.ids.has(t.id);
}

/** Über mehrere Projekte (Suche, Mein Tag, Eingang) – wie `crossCondition`, aber Aufgaben-genau */
export function crossTaskCondition(restricted: Map<string, Access>, projectCol: AnyPgColumn, idCol: AnyPgColumn, areaCol: AnyPgColumn | SQL): SQL | undefined {
  if (!restricted.size) return undefined;
  const parts: SQL[] = [notInArray(projectCol, [...restricted.keys()])];
  for (const [id, a] of restricted) parts.push(and(eq(projectCol, id), taskCondition(a, idCol, areaCol) ?? sql`true`)!);
  return or(...parts);
}

/** Ereignisse (Verlauf, Live): Struktur immer, Inhalte nur aus sichtbaren Bereichen bzw. sichtbaren Aufgaben */
export function eventCondition(access: Access): SQL | undefined {
  // ADR 0064: Vorgänge im Projekteingang sehen nur Leitung und Mitglieder mit „Bearbeiten“
  // ADR 0082: Budget ebenso (Beträge nur für Bearbeitende)
  // ADR 0237: je Datenwerkzeug
  const data = hiddenData(access);
  const intake = data.length ? and(...data.map((x) => sql`${schema.event.type} not like ${x + '%'}`)) : undefined;
  // ADR 0084: Ziele & Risiken nie für Gäste
  const members = access.guest ? sql`${schema.event.type} not like 'goal.%' and ${schema.event.type} not like 'risk.%'` : undefined;
  const base = eventConditionBase(access);
  // ADR 0113: nur eigene Vorgänge – fremde Vorgangs- und Regel-Ereignisse nicht im Verlauf
  const owner = access.intakeOwner
    ? sql`(${schema.event.type} not like 'intake.%' or ${schema.event.entityId} in (select i.id::text from intake_item i where i.assignee_id = ${access.intakeOwner})) and ${schema.event.type} not like 'automation.%'`
    : undefined;
  // ADR 0235: Ereignisse verborgener Werkzeuge
  const hidden = hiddenEventPrefixes(access);
  const tools = hidden.length ? and(...hidden.map((x) => sql`${schema.event.type} not like ${x + '%'}`)) : undefined;
  const parts = [intake, members, base, owner, tools].filter((x): x is SQL => !!x);
  return parts.length ? and(...parts) : undefined;
}

/** ADR 0113: Bedingung für Vorgänge (Bereich + ggf. nur zugewiesene) */
export function intakeCondition(access: Access, areaCol: AnyPgColumn, assigneeCol: AnyPgColumn): SQL | undefined {
  const parts = [areaCondition(access, areaCol), access.intakeOwner ? eq(assigneeCol, access.intakeOwner) : undefined].filter((x): x is SQL => !!x);
  return parts.length ? and(...parts) : undefined;
}

/** JS-Gegenstück: sieht die Person diesen Vorgang? (Stufe prüft `seesIntake` getrennt) */
export function seesIntakeItem(access: Access, item: { areaId: string | null; assigneeId: string | null }): boolean {
  return access.sees(item.areaId) && (!access.intakeOwner || item.assigneeId === access.intakeOwner);
}

/** ADR 0064: Projekteingang – nie für Gäste, nur mit Stufe „Bearbeiten“ */
export function seesIntake(access: Pick<Access, 'guest' | 'stage'> | undefined): boolean {
  return !access?.guest && stageOf(access) === 'edit';
}

function eventConditionBase(access: Access): SQL | undefined {
  if (access.full) return undefined;
  const cond = areaCondition(access, schema.event.areaId);
  if (!access.tasks) return or(eq(schema.event.scoped, false), cond);
  // ADR 0063: bei „Material aus“ bleiben Struktur-Ereignisse (Listen, Abschnitte, Bereiche) der Freigabe sichtbar
  const structure = access.structure
    ? and(isNull(schema.event.taskId), sql`split_part(${schema.event.type}, '.', 1) in ('list', 'section', 'area')`, areaCondition({ ...access, ...access.structure, full: false }, schema.event.areaId) ?? sql`true`)
    : undefined;
  return or(
    eq(schema.event.scoped, false),
    structure,
    and(isNull(schema.event.taskId), cond ?? sql`true`),
    and(isNotNull(schema.event.taskId), taskCondition(access, schema.event.taskId as AnyPgColumn, schema.event.areaId) ?? sql`true`),
  );
}

const STRUCTURE_EVENT = /^(list|section|area)\./;

/** JS-Gegenstück für den Live-Abgleich */
export function seesEvent(access: Access | undefined, e: { scoped: boolean; areaId: string | null; taskId: string | null; type?: string }): boolean {
  if (access && e.type && hiddenData(access).some((x) => e.type!.startsWith(x))) return false;
  if (access?.guest && (e.type?.startsWith('goal.') || e.type?.startsWith('risk.'))) return false;
  // ADR 0235: verborgene Werkzeuge
  if (access?.tools && e.type && hiddenEventPrefixes(access).some((x) => e.type!.startsWith(x))) return false;
  // ADR 0113: live ohne Vorgangs-/Regel-Ereignisse (Zuweisung ist im Ereignis nicht sicher prüfbar) – Liste lädt neu
  if (access?.intakeOwner && (e.type?.startsWith('intake.') || e.type?.startsWith('automation.'))) return false;
  if (!access || !e.scoped) return true;
  if (!e.taskId && access.structure && e.type && STRUCTURE_EVENT.test(e.type)) return access.structure.sees(e.areaId);
  return e.taskId ? seesTask(access, { id: e.taskId, areaId: e.areaId }) : access.sees(e.areaId);
}

/* ---------- Bereich eines Inhalts ermitteln ---------- */

export type EntityKind = 'task' | 'list' | 'section' | 'comment' | 'attachment' | 'checklist' | 'file' | 'folder' | 'page' | 'pageComment' | 'docAsset' | 'topic' | 'post' | 'message' | 'area' | 'intake' | 'event' | 'decision' | 'goal' | 'risk' | 'budget' | 'contact' | 'shift' | 'journal' | 'approval' | 'inspection' | 'runsheet' | 'plan';

export interface EntityArea {
  projectId: string;
  areaId: string | null;
  /** P21: zugehörige Aufgabe (Aufgabe, Kommentar, Anhang, Checklistenpunkt) */
  taskId?: string;
}

/** Projekt und Bereich eines Inhalts – null, wenn es ihn nicht gibt */
export async function areaOf(q: Q, kind: EntityKind, id: string): Promise<EntityArea | null> {
  const s = schema;
  const one = async (query: Promise<EntityArea[]>) => (await query)[0] ?? null;
  switch (kind) {
    case 'approval': {
      const [a] = await q.select({ projectId: s.approval.projectId, kind: s.approval.targetKind, id: s.approval.targetId }).from(s.approval).where(eq(s.approval.id, id));
      if (!a) return null;
      const at = await areaOf(q, a.kind, a.id);
      return at?.projectId === a.projectId ? at : null;
    }
    case 'task':
      return one(q.select({ projectId: s.task.projectId, areaId: s.task.areaId, taskId: s.task.id }).from(s.task).where(eq(s.task.id, id)));
    case 'list':
      return one(q.select({ projectId: s.taskList.projectId, areaId: s.taskList.areaId }).from(s.taskList).where(eq(s.taskList.id, id)));
    case 'section':
      return one(
        q.select({ projectId: s.section.projectId, areaId: s.taskList.areaId }).from(s.section).innerJoin(s.taskList, eq(s.taskList.id, s.section.listId)).where(eq(s.section.id, id)),
      );
    case 'comment':
      return one(q.select({ projectId: s.comment.projectId, areaId: s.task.areaId, taskId: s.task.id }).from(s.comment).innerJoin(s.task, eq(s.task.id, s.comment.taskId)).where(eq(s.comment.id, id)));
    case 'attachment':
      return one(
        q.select({ projectId: s.attachment.projectId, areaId: s.task.areaId, taskId: s.task.id }).from(s.attachment).innerJoin(s.task, eq(s.task.id, s.attachment.taskId)).where(eq(s.attachment.id, id)),
      );
    case 'checklist':
      return one(
        q
          .select({ projectId: s.checklistItem.projectId, areaId: s.task.areaId, taskId: s.task.id })
          .from(s.checklistItem)
          .innerJoin(s.task, eq(s.task.id, s.checklistItem.taskId))
          .where(eq(s.checklistItem.id, id)),
      );
    case 'file':
      return one(q.select({ projectId: s.file.projectId, areaId: s.folder.areaId }).from(s.file).leftJoin(s.folder, eq(s.folder.id, s.file.folderId)).where(eq(s.file.id, id)));
    case 'folder':
      return one(q.select({ projectId: s.folder.projectId, areaId: s.folder.areaId }).from(s.folder).where(eq(s.folder.id, id)));
    case 'page':
      return one(q.select({ projectId: s.docPage.projectId, areaId: s.docPage.areaId }).from(s.docPage).where(eq(s.docPage.id, id)));
    case 'pageComment':
      return one(
        q.select({ projectId: s.docComment.projectId, areaId: s.docPage.areaId }).from(s.docComment).innerJoin(s.docPage, eq(s.docPage.id, s.docComment.pageId)).where(eq(s.docComment.id, id)),
      );
    case 'docAsset':
      return one(q.select({ projectId: s.docAsset.projectId, areaId: s.docPage.areaId }).from(s.docAsset).innerJoin(s.docPage, eq(s.docPage.id, s.docAsset.pageId)).where(eq(s.docAsset.id, id)));
    case 'journal':
      return one(q.select({ projectId: s.journalEntry.projectId, areaId: s.journalEntry.areaId }).from(s.journalEntry).where(eq(s.journalEntry.id, id)));
    case 'topic':
      return one(q.select({ projectId: s.talkTopic.projectId, areaId: s.talkTopic.areaId }).from(s.talkTopic).where(eq(s.talkTopic.id, id)));
    case 'post':
      return one(
        q.select({ projectId: s.talkPost.projectId, areaId: s.talkTopic.areaId }).from(s.talkPost).innerJoin(s.talkTopic, eq(s.talkTopic.id, s.talkPost.topicId)).where(eq(s.talkPost.id, id)),
      );
    case 'message':
      // Projektchat: projektweit, gehört zu „Allgemein“
      return one(q.select({ projectId: s.talkMessage.projectId, areaId: sql<null>`null::uuid` }).from(s.talkMessage).where(eq(s.talkMessage.id, id)));
    case 'area':
      return one(q.select({ projectId: s.area.projectId, areaId: s.area.id }).from(s.area).where(eq(s.area.id, id)));
    case 'intake':
      return one(q.select({ projectId: s.intakeItem.projectId, areaId: s.intakeItem.areaId }).from(s.intakeItem).where(eq(s.intakeItem.id, id)));
    case 'event':
      return one(q.select({ projectId: s.projectEvent.projectId, areaId: s.projectEvent.areaId }).from(s.projectEvent).where(eq(s.projectEvent.id, id)));
    case 'inspection':
      return one(q.select({ projectId: s.inspection.projectId, areaId: s.inspection.areaId }).from(s.inspection).where(eq(s.inspection.id, id)));
    case 'runsheet':
      return one(q.select({ projectId: s.runSheet.projectId, areaId: s.runSheet.areaId }).from(s.runSheet).where(eq(s.runSheet.id, id)));
    case 'plan':
      return one(q.select({ projectId: s.projectPlan.projectId, areaId: s.projectPlan.areaId }).from(s.projectPlan).where(eq(s.projectPlan.id, id)));
    case 'decision':
      return one(q.select({ projectId: s.decisionRequest.projectId, areaId: s.decisionRequest.areaId }).from(s.decisionRequest).where(eq(s.decisionRequest.id, id)));
    case 'goal':
      return one(q.select({ projectId: s.projectGoal.projectId, areaId: s.projectGoal.areaId }).from(s.projectGoal).where(eq(s.projectGoal.id, id)));
    case 'risk':
      return one(q.select({ projectId: s.projectRisk.projectId, areaId: s.projectRisk.areaId }).from(s.projectRisk).where(eq(s.projectRisk.id, id)));
    case 'budget':
      return one(q.select({ projectId: s.budgetLine.projectId, areaId: s.budgetLine.areaId }).from(s.budgetLine).where(eq(s.budgetLine.id, id)));
    case 'contact':
      return one(q.select({ projectId: s.projectContact.projectId, areaId: s.projectContact.areaId }).from(s.projectContact).where(eq(s.projectContact.id, id)));
    case 'shift':
      return one(q.select({ projectId: s.projectShift.projectId, areaId: s.projectShift.areaId }).from(s.projectShift).where(eq(s.projectShift.id, id)));
  }
}

/* ---------- Hilfen für Anwendungsfälle ---------- */

/** ADR 0063: Struktur (Listen, Abschnitte, Bereiche) – wie `ctxSees`, aber auch bei „Material aus“ */
export function ctxSeesStructure(ctx: { access?: Access }, areaId: string | null | undefined): boolean {
  return seesStructure(ctx.access, areaId ?? null);
}

/** Sieht der Kontext diesen Bereich? Ohne Zugriffsangabe (interne Abläufe) gilt volle Sicht. */
export function ctxSees(ctx: { access?: Access }, areaId: string | null | undefined): boolean {
  return !ctx.access || ctx.access.sees(areaId ?? null);
}

/**
 * Sichtbarkeit hat sich geändert (Bereich „nur fürs Team“, Team, Zuordnung eines Inhalts zu einem anderen
 * Bereich): Clients laden den Projektstand neu, Verbindungen berechnen ihren Zugriffsbereich neu.
 */
export async function emitAccessChanged(tx: Tx, ctx: { workspaceId: string; projectId: string; actor: { id: string } }, opId: string | null) {
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'access.changed', actorId: ctx.actor.id, opId });
}

/**
 * Inhalte haben den Bereich gewechselt: frühere Verlaufseinträge (Ereignisse mit `meta`) wandern mit, damit der
 * Verlauf nichts zeigt, was im neuen Bereich verborgen ist. `ids` = betroffene Inhalte (auch Aufgaben-IDs für
 * Kommentare und Anhänge, die im Verlauf über `meta.taskId` hängen).
 */
/** includeMaterial also retags historical payloads and comment parent references. */
export async function retagEvents(tx: Tx, projectId: string, ids: string[], areaId: string | null, includeMaterial = false) {
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 1000) {
    const part = ids.slice(i, i + 1000);
    await tx
      .update(schema.event)
      .set({ areaId })
      .where(
        and(
          eq(schema.event.scopeType, 'project'),
          eq(schema.event.scopeId, projectId),
          eq(schema.event.scoped, true),
          includeMaterial ? undefined : sql`${schema.event.meta} is not null`,
          or(inArray(schema.event.entityId, part), inArray(sql`${schema.event.meta}->>'taskId'`, part), ...(includeMaterial ? [inArray(sql`${schema.event.payload}->>'pageId'`, part), inArray(sql`${schema.event.payload}->>'fileId'`, part)] : [])),
        ),
      );
  }
}

/** Bereich aufgelöst: Verlaufseinträge wandern mit den Inhalten eine Ebene nach oben */
export async function retagArea(tx: Tx, projectId: string, from: string, to: string | null) {
  await tx
    .update(schema.event)
    .set({ areaId: to })
    .where(and(eq(schema.event.scopeType, 'project'), eq(schema.event.scopeId, projectId), eq(schema.event.scoped, true), eq(schema.event.areaId, from)));
}

/**
 * N01 (0.140): Leserkreis beim Verschieben – wer sieht im Ziel (Bereich `toArea`) mindestens einen Inhalt, den er vorher
 * (Bereiche `fromAreas` im Quellprojekt) nicht sah? Dieselbe Regel wie beim Lesen (`accessFor`).
 */
export async function newReaders(q: Q, fromProject: string, fromAreas: (string | null)[], toProject: string, toArea: string | null): Promise<string[]> {
  const members = async (pid: string) => q.select({ u: schema.projectMember.userId, role: schema.projectMember.role }).from(schema.projectMember).where(eq(schema.projectMember.projectId, pid));
  const before = new Map<string, Access>();
  for (const m of await members(fromProject)) before.set(m.u, await accessFor(q, fromProject, m.u, m.role));
  const out: string[] = [];
  for (const m of await members(toProject)) {
    const after = await accessFor(q, toProject, m.u, m.role);
    if (!after.sees(toArea)) continue;
    const was = before.get(m.u);
    if (!was || fromAreas.some((a) => !was.sees(a))) out.push(m.u);
  }
  return out.sort();
}
