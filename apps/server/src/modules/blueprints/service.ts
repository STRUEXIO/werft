import { signalCreated } from '../tasks/service.js';
import { BLUEPRINT_INDUSTRIES, blueprintSchema, nextOnDate } from '@werft/contracts';
import { getInstance } from '../administration/repository.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { planState } from './planState.js';
import * as schedule from '../schedule/service.js';
import { assignProjectCover } from '../administration/copy.js';
import { projectEvent } from '../schedule/schema.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { JSONContent } from '@tiptap/core';
import type {
  AnchorRule,
  AnchorShiftDto,
  Blueprint,
  BlueprintModule,
  BlueprintIndustriesDto,
  BlueprintIndustry,
  BlueprintPlanDto,
  BlueprintSummaryDto,
  InstallBlueprintInput,
  ProjectDto,
  ProjectPlanDto,
  SetupStepDto,
} from '@werft/contracts';
import { addDays, DEFAULT_STATUSES, fromAnchor, GERMAN_PRESET_WORDS, keysBetween, presetElements, todayIn, type ProjectTool } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { config } from '../../app/config.js';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, seesStructure, toolAccess } from '../access/service.js';
import { jsonToHtml, jsonToState, jsonToText } from '../docs/richtext.js';
import { markdownToJson } from '../docs/package.js';
import * as projects from '../projects/repository.js';
import * as workspaces from '../workspaces/repository.js';
import type { ProjectSettings } from '../projects/schema.js';
import { CATALOG } from './catalog.js';
import { calendarOf } from '../workspaces/calendar.js';
import { recipeParams, RECIPE_TRIGGER, viewFiltersSchema, type ViewFilters } from '@werft/contracts';
import { fillBoard, shiftBoundTasks } from '../tasks/service.js';
import { t } from '../../platform/i18n/index.js';

/**
 * Vorlagenkatalog (ADR 0062): Vorschau ohne Schreibwirkung, idempotente Installation (opId) in EINER Transaktion,
 * Stichtage (G05) mit Vorschau beim Verschieben, Fachrollen als Platzhalter (keine Rechte), Arbeitsbausteine (G13).
 * Erzeugt normale Werft-Inhalte mit neuen IDs; nichts wird veröffentlicht, versendet oder aktiviert.
 */
const { project, projectMember, area, areaMember, taskList, taskStatus, task, taskAssignee, taskDependency, checklistItem, folder, docPage, docContent, contentLink, projectPin, user, workspaceMember } = schema;
const today = () => todayIn(config.timeZone);

/* ---------- Katalog prüfen ---------- */

/** Referenzen eines Manifests prüfen (beim Laden und im Test) – wirft mit verständlicher Meldung */
export function validateBlueprint(bp: Blueprint): void {
  const fail = (m: string) => {
    throw new Error(`Vorlage ${bp.key}: ${m}`);
  };
  const parts: { name: string; c: Pick<BlueprintModule, 'areas' | 'lists' | 'folders' | 'tasks' | 'pages' | 'links' | 'events' | 'tools' | 'budget' | 'resources' | 'goals' | 'risks' | 'approvalSteps' | 'topics' | 'runSheets' | 'materialLists' | 'guestLists' | 'floorPlans'> }[] = [{ name: 'Grundpaket', c: bp }, ...bp.modules.map((m) => ({ name: m.key, c: m }))];
  const all = { areas: new Set<string>(), lists: new Set<string>(), folders: new Set<string>(), tasks: new Set<string>(), pages: new Set<string>(), events: new Set<string>(), budget: new Set<string>(), resources: new Set<string>(), goals: new Set<string>(), risks: new Set<string>() };
  for (const { c } of parts) {
    for (const [k, set] of [['areas', all.areas], ['lists', all.lists], ['folders', all.folders], ['tasks', all.tasks], ['pages', all.pages], ['events', all.events], ['budget', all.budget], ['resources', all.resources], ['goals', all.goals], ['risks', all.risks]] as const) {
      for (const x of c[k]) {
        if (set.has(x.key)) fail(`doppelter Schlüssel ${k}:${x.key}`);
        set.add(x.key);
      }
    }
  }
  const roles = new Set(bp.roles.map((r) => r.key));
  const baseAnchors = new Set(bp.anchors.map((a) => a.key));
  // ADR 0338: a repeatable module may bring key dates of its own (created anew for every run)
  for (const m of bp.modules) {
    if (m.instanceAnchors.length && !m.repeatable) fail(`${m.key}: eigene Stichtage nur bei wiederholbaren Bausteinen`);
    for (const a of m.instanceAnchors) if (baseAnchors.has(a.key)) fail(`${m.key}: Stichtag ${a.key} gibt es schon in der Vorlage`);
  }
  const anchorsOf = (part: string) => new Set([...baseAnchors, ...(bp.modules.find((m) => m.key === part)?.instanceAnchors ?? []).map((a) => a.key)]);
  for (const { name, c } of parts) {
    const anchors = anchorsOf(name);
    for (const l of c.lists) if (l.area && !all.areas.has(l.area)) fail(`${name}: Liste ${l.key} → unbekannter Bereich ${l.area}`);
    for (const f of c.folders) if (f.area && !all.areas.has(f.area)) fail(`${name}: Ordner ${f.key} → unbekannter Bereich ${f.area}`);
    for (const p of c.pages) if (p.area && !all.areas.has(p.area)) fail(`${name}: Notiz ${p.key} → unbekannter Bereich ${p.area}`);
    for (const t of c.tasks) {
      if (t.list && !all.lists.has(t.list)) fail(`${name}: Aufgabe ${t.key} → unbekannte Liste ${t.list}`);
      if (t.role && !roles.has(t.role)) fail(`${name}: Aufgabe ${t.key} → unbekannte Rolle ${t.role}`);
      for (const r of [t.due, t.start]) if (r && !anchors.has(r.anchor)) fail(`${name}: Aufgabe ${t.key} → unbekannter Stichtag ${r.anchor}`);
      // ADR 0345: calendar date instead of a key date – not both, and it needs a repetition to be worth it
      if (t.onDate && (t.due || t.bind)) fail(`${name}: Aufgabe ${t.key} → Kalenderdatum und Stichtag zugleich`);
      if (t.onDate && !t.repeat) fail(`${name}: Aufgabe ${t.key} → Kalenderdatum ohne Wiederholung`);
      for (const d of t.dependsOn ?? []) if (!all.tasks.has(d) || d === t.key) fail(`${name}: Aufgabe ${t.key} → unbekannter Vorgänger ${d}`);
      // ADR 0118: Vorbereitung relativ zu einem Termin – nur mit bekanntem Termin, nie zugleich mit Stichtag-Frist
      if (t.bind) {
        const ev = parts.flatMap((x) => x.c.events).find((e) => e.key === t.bind);
        if (!ev) fail(`${name}: Aufgabe ${t.key} → unbekannter Termin ${t.bind}`);
        else if (!t.due || t.due.anchor !== ev.start.anchor) fail(`${name}: Aufgabe ${t.key} → Bindung braucht eine Frist am Stichtag des Termins`);
        else if (ev.start.offset !== 0 && (ev.start.unit !== 'days' || t.due.unit !== 'days')) fail(`${name}: Aufgabe ${t.key} → Termin mit Versatz nur in Kalendertagen`);
      }
    }
    for (const e of c.events) {
      if (e.area && !all.areas.has(e.area)) fail(`${name}: Termin ${e.key} → unbekannter Bereich ${e.area}`);
      for (const r of [e.start, e.end]) if (r && !anchors.has(r.anchor)) fail(`${name}: Termin ${e.key} → unbekannter Stichtag ${r.anchor}`);
      if (!!e.startTime !== !!e.endTime) fail(`${name}: Termin ${e.key} braucht Beginn UND Ende`);
      if (!bp.tools.includes('events') && !(c.tools ?? []).includes('events')) fail(`${name}: Termin ${e.key} ohne Werkzeug „Termine“`);
    }
    // ADR 0087: Fachwerkzeuge – Bereich gültig, Werkzeug zugeschaltet, Rollen der Freigabestufen bekannt
    const has = (tool: string) => bp.tools.includes(tool as never) || (c.tools ?? []).includes(tool as never);
    for (const [k, tool, label] of [['budget', 'budget', 'Budgetposition'], ['resources', 'resources', 'Ressource'], ['goals', 'goals', 'Ziel'], ['risks', 'goals', 'Risiko']] as const)
      for (const x of c[k]) {
        if (x.area && !all.areas.has(x.area)) fail(`${name}: ${label} ${x.key} → unbekannter Bereich ${x.area}`);
        if (!has(tool)) fail(`${name}: ${label} ${x.key} ohne Werkzeug „${tool}“`);
      }
    for (const st of c.approvalSteps) for (const r of st.roles) if (!roles.has(r)) fail(`${name}: Freigabestufe „${st.name}“ → unbekannte Rolle ${r}`);
    // ADR 0353: run sheets, material lists and guest lists – at an event of the same part, tool switched on
    const ownEvents = new Set(c.events.map((e) => e.key));
    for (const r of c.runSheets) {
      if (!ownEvents.has(r.event)) fail(`${name}: Ablaufplan ${r.key} → Termin ${r.event} fehlt in diesem Teil`);
      if (!has('events')) fail(`${name}: Ablaufplan ${r.key} ohne Werkzeug „Termine“`);
      if (r.area && !all.areas.has(r.area)) fail(`${name}: Ablaufplan ${r.key} → unbekannter Bereich ${r.area}`);
      for (const row of r.rows) for (const k of Object.keys(row.extra)) if (!r.columns.includes(k)) fail(`${name}: Ablaufplan ${r.key} → unbekannte Spalte ${k}`);
    }
    for (const m of c.materialLists) {
      if (m.event && !ownEvents.has(m.event)) fail(`${name}: Materialliste ${m.key} → Termin ${m.event} fehlt in diesem Teil`);
      if (!has('resources')) fail(`${name}: Materialliste ${m.key} ohne Werkzeug „Einsätze“`);
      if (m.area && !all.areas.has(m.area)) fail(`${name}: Materialliste ${m.key} → unbekannter Bereich ${m.area}`);
    }
    for (const f of c.floorPlans) {
      if (f.event && !ownEvents.has(f.event)) fail(`${name}: Plan ${f.key} → Termin ${f.event} fehlt in diesem Teil`);
      if (!has('plans')) fail(`${name}: Plan ${f.key} ohne Werkzeug „Pläne“`);
      if (f.area && !all.areas.has(f.area)) fail(`${name}: Plan ${f.key} → unbekannter Bereich ${f.area}`);
    }
    for (const g of c.guestLists) {
      if (!ownEvents.has(g.event)) fail(`${name}: Gästeliste → Termin ${g.event} fehlt in diesem Teil`);
      if (!has('people')) fail(`${name}: Gästeliste ohne Werkzeug „Personen“`);
    }
    for (const l of c.links) {
      for (const r of [l.from, l.to]) {
        const set = r.kind === 'task' ? all.tasks : r.kind === 'page' ? all.pages : r.kind === 'event' ? all.events : r.kind === 'goal' ? all.goals : r.kind === 'risk' ? all.risks : r.kind === 'budget' ? all.budget : all.folders;
        if (!set.has(r.key)) fail(`${name}: Beziehung → unbekannt ${r.kind}:${r.key}`);
      }
      if (l.from.kind === 'folder' || (l.to.kind === 'folder' && l.from.kind !== 'task')) fail(`${name}: Ordner nur als Material einer Aufgabe`);
    }
  }
  // Ergänzungsbericht: Formulare und Regeln – Bezüge gültig, Parameter nach Rezept gültig, Werkzeug „Eingang“ vorhanden
  const moduleTools = new Set(bp.modules.flatMap((m) => m.tools));
  for (const { name, c } of [{ name: 'Grundpaket', c: bp as Pick<BlueprintModule, 'forms' | 'rules' | 'tools'> }, ...bp.modules.map((m) => ({ name: m.key, c: m }))]) {
    const tools = new Set([...bp.tools, ...(c.tools ?? [])]);
    for (const f of c.forms) {
      if (f.area && !all.areas.has(f.area)) fail(`${name}: Formular ${f.key} → unbekannter Bereich ${f.area}`);
      if (!tools.has('intake')) fail(`${name}: Formular ${f.key} ohne Werkzeug „Eingang“`);
      if (f.verifyEmail && !f.fields.some((x) => x.role === 'email' && x.kind === 'email' && x.required && !x.showIf)) fail(`${name}: Formular ${f.key} bestätigt E-Mail ohne Pflichtfeld „E-Mail“`);
    }
    for (const r of c.rules) {
      if (r.list && !all.lists.has(r.list)) fail(`${name}: Regel ${r.key} → unbekannte Liste ${r.list}`);
      if (r.area && !all.areas.has(r.area)) fail(`${name}: Regel ${r.key} → unbekannter Bereich ${r.area}`);
      const anchor = (r.params as { anchor?: string }).anchor;
      if (anchor?.startsWith('anchor:') && !anchorsOf(name).has(anchor.slice(7))) fail(`${name}: Regel ${r.key} → unbekannter Stichtag ${anchor}`);
      if (r.form && !c.forms.some((f) => f.key === r.form)) fail(`${name}: Regel ${r.key} → unbekanntes Formular ${r.form} (gleicher Teil)`);
      const probe = { ...r.params, ...(r.list ? { listId: '00000000-0000-4000-8000-000000000000' } : {}), ...(r.area ? { areaId: '00000000-0000-4000-8000-000000000000' } : {}), ...(r.form ? { formId: '00000000-0000-4000-8000-000000000000' } : {}) };
      if (!recipeParams[r.recipe].safeParse(probe).success) fail(`${name}: Regel ${r.key} hat ungültige Einstellungen`);
    }
  }
  void moduleTools;
  // 0.98 (ADR 0098): Labels, Felder, Abschnitte, Ansichten, Gesprächsentwürfe
  const labelKeys = new Set<string>();
  for (const l of bp.labels) {
    if (labelKeys.has(l.key)) fail(`doppelter Schlüssel labels:${l.key}`);
    labelKeys.add(l.key);
  }
  const fieldByKey = new Map<string, Blueprint['fields'][number]>();
  for (const f of bp.fields) {
    if (fieldByKey.has(f.key)) fail(`doppelter Schlüssel fields:${f.key}`);
    if ((f.kind === 'select') !== !!f.options?.length) fail(`Feld ${f.key}: Auswahlwerte gehören (nur) zu „Auswahl“`);
    fieldByKey.set(f.key, f);
  }
  const fieldValueOk = (f: Blueprint['fields'][number], v: unknown) =>
    f.kind === 'number' ? typeof v === 'number' : f.kind === 'checkbox' ? typeof v === 'boolean' : f.kind === 'date' ? typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) : f.kind === 'select' ? typeof v === 'string' && f.options!.some((o) => o.id === v) : typeof v === 'string';
  const sectionsOf = new Map<string, Set<string>>();
  for (const { c } of parts) for (const l of c.lists) sectionsOf.set(l.key, new Set((l.sections ?? []).map((x) => x.key)));
  for (const { name, c } of [{ name: 'Grundpaket', c: bp as Pick<BlueprintModule, 'tasks' | 'topics' | 'tools'> }, ...bp.modules.map((m) => ({ name: m.key, c: m }))]) {
    for (const t of c.tasks) {
      if (t.section && (!t.list || !sectionsOf.get(t.list)?.has(t.section))) fail(`${name}: Aufgabe ${t.key} → unbekannter Abschnitt ${t.section}`);
      for (const l of t.labels ?? []) if (!labelKeys.has(l)) fail(`${name}: Aufgabe ${t.key} → unbekanntes Label ${l}`);
      for (const [k, v] of Object.entries(t.fields ?? {})) {
        const f = fieldByKey.get(k);
        if (!f) fail(`${name}: Aufgabe ${t.key} → unbekanntes Feld ${k}`);
        else if (!fieldValueOk(f, v)) fail(`${name}: Aufgabe ${t.key} → ungültiger Wert für Feld ${k}`);
      }
    }
    for (const tp of c.topics) {
      if (tp.area && !all.areas.has(tp.area)) fail(`${name}: Gesprächsentwurf ${tp.key} → unbekannter Bereich ${tp.area}`);
      if (!bp.tools.includes('talk') && !(c.tools ?? []).includes('talk')) fail(`${name}: Gesprächsentwurf ${tp.key} ohne Werkzeug „Gespräche“`);
    }
  }
  for (const v of bp.views) {
    if (v.filters.label && !labelKeys.has(v.filters.label)) fail(`Ansicht ${v.key} → unbekanntes Label ${v.filters.label}`);
    if (v.filters.field) {
      const [k, val] = v.filters.field.split(':') as [string, string];
      const f = fieldByKey.get(k);
      if (!f) fail(`Ansicht ${v.key} → unbekanntes Feld ${k}`);
      else if (f.kind !== 'select' || !f.options!.some((o) => o.id === val)) fail(`Ansicht ${v.key} → Feldfilter nur auf Auswahlwerte`);
    }
    if (v.filters.sort?.startsWith('f:')) fail(`Ansicht ${v.key}: Sortierung nach Feld nicht in Vorlagen`);
  }
  for (const p of bp.pins) if (!all.pages.has(p.key)) fail(`Anheften → unbekannte Notiz ${p.key}`);
  if (bp.home !== 'tasks' && !bp.tools.includes(bp.home as ProjectTool)) fail(`Startseite ${bp.home} ist kein zugeschaltetes Werkzeug`);
  const usesFolders = parts.some((p) => p.c.folders.length > 0);
  const usesPages = parts.some((p) => p.c.pages.length > 0);
  if (usesFolders && !bp.tools.includes('files')) fail('Ordner ohne Werkzeug „Dateien“');
  if (usesPages && !bp.tools.includes('docs')) fail('Notizen ohne Werkzeug „Notizen“');
  for (const t of bp.tasks) if (!/^[A-ZÄÖÜ]/.test(t.title)) fail(`Aufgabe ${t.key} beginnt nicht groß`);
}
for (const bp of CATALOG) validateBlueprint(bp);

/** Entwicklerbericht S. 23: die zwölf empfohlenen ersten Vorlagen – im Katalog zuerst */
export const RECOMMENDED = ['T01', 'T02', 'T05', 'T07', 'T08', 'T13', 'T19', 'T25', 'T27', 'T31', 'T43', 'T49'];

/* ---------- ADR 0337: Branchen ---------- */

export async function hiddenIndustries(q: Tx | typeof db = db): Promise<BlueprintIndustry[]> {
  const hidden = (await getInstance(q))?.catalog?.hiddenIndustries ?? [];
  return BLUEPRINT_INDUSTRIES.filter((i) => hidden.includes(i));
}
/** Listed unless every industry of the template is hidden; general templates (no industry) always stay */
export const listed = (b: Pick<Blueprint, 'industries'>, hidden: readonly string[]) => !b.industries.length || b.industries.some((i) => !hidden.includes(i));

export async function industriesDto(actor: SessionUser): Promise<BlueprintIndustriesDto> {
  requireInstanceAdmin(actor);
  const counts: BlueprintIndustriesDto['counts'] = {};
  for (const b of CATALOG) for (const i of b.industries) counts[i] = (counts[i] ?? 0) + 1;
  return { hidden: await hiddenIndustries(), counts };
}

export async function setIndustries(actor: SessionUser, input: { opId: string; hidden: BlueprintIndustry[] }) {
  requireInstanceAdmin(actor);
  const hidden = BLUEPRINT_INDUSTRIES.filter((i) => input.hidden.includes(i));
  await runOperation({ scope: 'instance', actorId: actor.id, opId: input.opId, kind: 'instance.blueprint-industries', request: { hidden } }, 200, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('werft.instance'))`);
    const row = await getInstance(tx);
    await tx
      .insert(schema.instanceSettings)
      .values({ id: 'instance', name: row?.name ?? config.instanceName, catalog: { hiddenIndustries: hidden } })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { catalog: { hiddenIndustries: hidden } } });
    return { hidden };
  });
  return industriesDto(actor);
}

/** Katalog mit „zuletzt von mir verwendet“ (nur eigene Projekte dieser Arbeitsgruppe, nie fremde Namen) */
export async function catalog(workspaceId: string, userId: string): Promise<BlueprintSummaryDto[]> {
  const hidden = await hiddenIndustries();
  const used = await db
    .select({ key: sql<string>`${schema.project.settings}->'blueprint'->>'key'`, at: sql<Date>`max(${schema.project.createdAt})` })
    .from(schema.project)
    .where(and(eq(schema.project.workspaceId, workspaceId), eq(schema.project.createdBy, userId), sql`${schema.project.settings}->'blueprint'->>'key' is not null`))
    .groupBy(sql`1`);
  const last = new Map(used.map((u) => [u.key, new Date(u.at).toISOString()]));
  return CATALOG.filter((b) => listed(b, hidden)).map((b) => ({
    key: b.key,
    name: b.name,
    category: b.category,
    industries: b.industries.filter((i) => !hidden.includes(i)),
    summary: b.summary,
    coverUrl: b.coverUrl,
    forWhom: b.forWhom,
    keywords: b.keywords,
    tools: b.tools,
    rights: b.rights,
    tasks: b.tasks.length,
    contentVersion: b.contentVersion,
    pages: b.pages.length,
    events: b.events.length,
    recommended: RECOMMENDED.includes(b.key),
    planned: b.capabilities.filter((c) => c.state === 'planned').length,
    lastUsedAt: last.get(b.key) ?? null,
  }));
}

export function blueprint(key: string): Blueprint {
  const b = CATALOG.find((x) => x.key === key);
  if (!b) throw notFound('Diese Vorlage gibt es nicht.');
  return b;
}

/* ---------- Notizinhalt aus einfacher Gliederung ---------- */

export function bodyToJson(title: string, body: string): JSONContent {
  const content: JSONContent[] = [];
  const text = (t: string): JSONContent[] => (t.trim() ? [{ type: 'text', text: t.trim() }] : []);
  let list: JSONContent | null = null;
  let tasks: JSONContent | null = null;
  const flush = () => {
    if (list) content.push(list);
    if (tasks) content.push(tasks);
    list = null;
    tasks = null;
  };
  for (const line of body.split('\n')) {
    if (/^# /.test(line)) {
      flush();
      if (line.slice(2).trim() !== title) content.push({ type: 'heading', attrs: { level: 1 }, content: text(line.slice(2)) });
    } else if (/^## /.test(line)) {
      flush();
      content.push({ type: 'heading', attrs: { level: 2 }, content: text(line.slice(3)) });
    } else if (/^- /.test(line)) {
      if (tasks) flush();
      list ??= { type: 'bulletList', content: [] };
      (list.content as JSONContent[]).push({ type: 'listItem', content: [{ type: 'paragraph', content: text(line.slice(2)) }] });
    } else if (/^\[ \] /.test(line)) {
      if (list) flush();
      tasks ??= { type: 'taskList', content: [] };
      (tasks.content as JSONContent[]).push({ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: text(line.slice(4)) }] });
    } else if (!line.trim()) flush();
    else {
      flush();
      content.push({ type: 'paragraph', content: text(line) });
    }
  }
  flush();
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

/* ---------- Termine aus Stichtagen ---------- */

const dateOf = (rule: AnchorRule | undefined, anchors: Record<string, string | null>, isHoliday?: (day: string) => boolean) => {
  if (!rule) return null;
  const a = anchors[rule.anchor];
  return a ? fromAnchor(a, rule.offset, rule.unit, isHoliday) : null;
};

/* ---------- Vorschau ---------- */

type Setup = Pick<InstallBlueprintInput, 'anchors' | 'roles' | 'modules'> & { roleTeams?: Record<string, string | null> };

function parts(bp: Blueprint, modules: string[]) {
  // ADR 0338: repeatable modules are added after installation, once per run
  const unknown = modules.filter((m) => !bp.modules.some((x) => x.key === m && !x.onlyFor && !x.repeatable));
  if (unknown.length) throw unprocessable('Diesen Baustein gibt es in der Vorlage nicht.', { modules: unknown });
  return [bp as Pick<Blueprint, 'areas' | 'lists' | 'folders' | 'tasks' | 'pages' | 'links' | 'forms' | 'rules' | 'events' | 'budget' | 'resources' | 'goals' | 'risks' | 'approvalSteps' | 'topics' | 'runSheets' | 'materialLists' | 'guestLists' | 'floorPlans'>, ...bp.modules.filter((m) => modules.includes(m.key))];
}

/** ADR 0103: Teammitglieder einer Fachrolle – nur aktive Mitglieder der Arbeitsgruppe (keine Gäste) */
async function teamPeople(q: Tx | typeof db, workspaceId: string, teamId: string) {
  const [t] = await q.select().from(schema.team).where(and(eq(schema.team.id, teamId), eq(schema.team.workspaceId, workspaceId), eq(schema.team.archived, false)));
  if (!t) throw unprocessable('Dieses Team gibt es in der Arbeitsgruppe nicht (mehr).', { roleTeams: ['unbekannt'] });
  const ids = t.memberIds;
  if (!ids.length) return { name: t.name, people: new Map<string, string>() };
  const rows = await q
    .select({ id: user.id, name: user.name })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(eq(workspaceMember.workspaceId, workspaceId), inArray(workspaceMember.userId, ids), eq(workspaceMember.suspended, false), sql`${workspaceMember.role} <> 'guest'`));
  return { name: t.name, people: new Map(rows.map((r) => [r.id, r.name])) };
}

async function roleTeamsOf(q: Tx | typeof db, workspaceId: string, bp: Blueprint, roleTeams: Record<string, string | null>) {
  const out = new Map<string, { teamId: string; name: string; people: Map<string, string> }>();
  for (const [k, teamId] of Object.entries(roleTeams)) if (teamId && bp.roles.some((r) => r.key === k)) out.set(k, { teamId, ...(await teamPeople(q, workspaceId, teamId)) });
  return out;
}

async function rolePeople(q: Tx | typeof db, workspaceId: string, bp: Blueprint, roles: Record<string, string | null>) {
  const ids = [...new Set(Object.entries(roles).filter(([k, v]) => v && bp.roles.some((r) => r.key === k)).map(([, v]) => v!))];
  if (!ids.length) return new Map<string, string>();
  const rows = await q
    .select({ id: user.id, name: user.name })
    .from(workspaceMember)
    .innerJoin(user, eq(user.id, workspaceMember.userId))
    .where(and(eq(workspaceMember.workspaceId, workspaceId), inArray(workspaceMember.userId, ids), eq(workspaceMember.suspended, false), sql`${workspaceMember.role} <> 'guest'`));
  if (rows.length !== ids.length) throw unprocessable('Rollen können nur Mitglieder der Arbeitsgruppe übernehmen (keine Gäste).', { roles: ['kein Mitglied'] });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * Nachprüfung 0.111 F03: EINE Auflösung der Werkzeuge – Grundpaket plus gewählte Bausteine, ohne Doppel, Reihenfolge
 * stabil (Grundpaket zuerst). Vorschau, Installation, Baustein ergänzen und die Reparatur bestehender Projekte nutzen sie.
 */
export function toolsOf(bp: Blueprint, moduleKeys: readonly string[]): ProjectTool[] {
  const out: ProjectTool[] = [...bp.tools];
  for (const m of bp.modules) if (moduleKeys.includes(m.key)) for (const t of m.tools) if (!out.includes(t)) out.push(t);
  return out;
}

export async function plan(actor: SessionUser, workspaceId: string, key: string, setup: Setup): Promise<BlueprintPlanDto> {
  const bp = blueprint(key);
  const ps = parts(bp, setup.modules);
  const people = await rolePeople(db, workspaceId, bp, setup.roles);
  const teams = await roleTeamsOf(db, workspaceId, bp, setup.roleTeams ?? {});
  for (const t of teams.values()) for (const [id, n] of t.people) people.set(id, n);
  const now = today();
  // ADR 0102: Werktage nach dem Feiertagskalender der Arbeitsgruppe
  const { isHoliday } = await calendarOf(workspaceId);
  const dated: BlueprintPlanDto['dated'] = [];
  const past: BlueprintPlanDto['past'] = [];
  let planned = 0;
  const counts = { tasks: 0, subtasks: 0, checklist: 0, pages: 0, folders: 0, areas: 0, lists: 0, links: 0, milestones: 0, forms: 0, rules: 0, events: 0, budget: 0, resources: 0, goals: 0, risks: 0, sections: 0, labels: bp.labels.length, fields: bp.fields.length, views: bp.views.length, topics: 0, runSheets: 0, materialLists: 0, guestLists: 0, floorPlans: 0 };
  for (const p of ps) {
    counts.sections += p.lists.reduce((n, l) => n + (l.sections?.length ?? 0), 0);
    counts.topics += p.topics.length;
    counts.areas += p.areas.length;
    counts.lists += p.lists.length;
    counts.folders += p.folders.length;
    counts.pages += p.pages.length;
    counts.links += p.links.length;
    counts.forms += p.forms.length;
    counts.rules += p.rules.length;
    counts.events += p.events.length;
    counts.budget += p.budget.length;
    counts.resources += p.resources.length;
    counts.goals += p.goals.length;
    counts.risks += p.risks.length;
    counts.runSheets += p.runSheets.length;
    counts.materialLists += p.materialLists.length;
    counts.guestLists += p.guestLists.length;
    counts.floorPlans += p.floorPlans.length;
    for (const t of p.tasks) {
      counts.tasks++;
      counts.subtasks += t.subtasks?.length ?? 0;
      counts.checklist += t.checklist?.length ?? 0;
      if (t.milestone) counts.milestones++;
      if (t.due) {
        const d = dateOf(t.due, setup.anchors, isHoliday);
        if (!d) planned++;
        else if (d < now) past.push({ title: t.title, date: d });
        else dated.push({ title: t.title, date: d, anchor: bp.anchors.find((a) => a.key === t.due!.anchor)?.name ?? t.due.anchor, milestone: !!t.milestone });
      } else if (t.onDate) dated.push({ title: t.title, date: nextOnDate(now, t.onDate), anchor: 'Kalender', milestone: !!t.milestone });
    }
  }
  dated.sort((a, b) => a.date.localeCompare(b.date));
  const members = [...people]
    .filter(([id]) => id !== actor.id)
    .map(([userId, name]) => ({ userId, name, roles: bp.roles.filter((r) => setup.roles[r.key] === userId || teams.get(r.key)?.people.has(userId)).map((r) => (teams.has(r.key) && setup.roles[r.key] !== userId ? `${r.name} (Team „${teams.get(r.key)!.name}“)` : r.name)) }));
  return {
    counts,
    dated,
    planned,
    past,
    members,
    openRoles: bp.roles.filter((r) => !setup.roles[r.key] && !teams.has(r.key)).map((r) => r.name),
    tools: toolsOf(bp, setup.modules),
    notCreated: [
      'Keine Einladungen, Gastlinks oder Projektlinks',
      'Keine E-Mails oder Benachrichtigungen an Dritte (nur Hinweise an zuständige Mitglieder)',
      'Formulare nur als Entwurf (nicht erreichbar), Regeln nur pausiert – du prüfst und schaltest sie ein',
      'Keine Beispielpersonen oder fremden Daten',
      ...(bp.rights === 'R4' ? ['Vertrauliches Projekt: Teilen per Link ist zu Beginn aus (Leitung kann es einschalten)'] : []),
    ],
  };
}

/* ---------- Installation ---------- */

interface Ctx {
  tx: Tx;
  bp: Blueprint;
  workspaceId: string;
  projectId: string;
  actor: SessionUser;
  anchors: Record<string, string | null>;
  roles: Record<string, string | null>;
  /** ADR 0103: Fachrolle → Teammitglieder (zuständig, sofern sie den Bereich sehen) */
  roleTeams: Record<string, string[]>;
  members: Set<string>;
  maps: { area: Map<string, string>; list: Map<string, string>; section: Map<string, string>; label: Map<string, string>; field: Map<string, string>; folder: Map<string, string>; task: Map<string, string>; page: Map<string, string>; event: Map<string, string>; goal: Map<string, string>; risk: Map<string, string>; form: Map<string, string>; budget: Map<string, string> };
  defaultList: string | null;
  openStatus: string;
  /** ADR 0102: Feiertage der Arbeitsgruppe (Werktage) und Zeitzone (Vorgabe für Termine) */
  isHoliday: (day: string) => boolean;
  zone: string;
}

async function seesArea(c: Ctx, userId: string, areaId: string | null) {
  if (!areaId) return true;
  const a = await accessFor(c.tx, c.projectId, userId, userId === c.actor.id ? 'lead' : 'member');
  return seesStructure(a, areaId);
}

/** Inhalte eines Teils (Grundpaket oder Baustein) anlegen – alle Schlüssel werden auf neue IDs abgebildet */
async function materialize(c: Ctx, part: Pick<Blueprint, 'areas' | 'lists' | 'folders' | 'tasks' | 'pages' | 'links' | 'forms' | 'rules' | 'events' | 'budget' | 'resources' | 'goals' | 'risks' | 'approvalSteps' | 'topics' | 'runSheets' | 'materialLists' | 'guestLists' | 'floorPlans'>): Promise<{ tasks: number }> {
  const done = await materializeContent(c, part);
  // Ergänzungsbericht: Formulare nur als Entwurf, Regeln nur pausiert – nichts wird durch eine Vorlage aktiv
  for (const f of part.forms) {
    const formId = randomUUID();
    c.maps.form.set(f.key, formId);
    await c.tx.insert(schema.intakeForm).values({ id: formId, workspaceId: c.workspaceId, projectId: c.projectId, areaId: f.area ? (c.maps.area.get(f.area) ?? null) : null, title: f.title, intro: f.intro, confirm: f.confirm, fields: f.fields, verifyEmail: !!f.verifyEmail, state: 'draft', token: randomBytes(18).toString('base64url'), createdBy: c.actor.id });
  }
  for (const r of part.rules) {
    const params = { ...r.params, ...(r.list ? { listId: c.maps.list.get(r.list) ?? null } : {}), ...(r.area ? { areaId: c.maps.area.get(r.area) ?? null } : {}), ...(r.form ? { formId: c.maps.form.get(r.form) ?? null } : {}) };
    await c.tx.insert(schema.automationRule).values({ id: randomUUID(), workspaceId: c.workspaceId, projectId: c.projectId, recipe: r.recipe, trigger: RECIPE_TRIGGER[r.recipe], name: r.name, params: recipeParams[r.recipe].parse(params) as Record<string, unknown>, state: 'paused', ownerId: c.actor.id });
  }
  return done;
}

/**
 * ADR 0353: run sheets, material lists and guest list settings of a template – at their event, the day taken from the
 * event (today while the event has no date yet). Row ids are new; own columns are matched by name.
 */
async function materializePlans(c: Ctx, part: Pick<Blueprint, 'runSheets' | 'materialLists' | 'guestLists' | 'floorPlans' | 'events'>, now: string) {
  const { tx, workspaceId, projectId } = c;
  const eventOf = async (key: string | undefined) => {
    const id = key ? c.maps.event.get(key) : undefined;
    if (!id) return null;
    const [e] = await tx.select({ id: schema.projectEvent.id, startDay: schema.projectEvent.startDay, endDay: schema.projectEvent.endDay, startAt: schema.projectEvent.startAt, timeZone: schema.projectEvent.timeZone, allDay: schema.projectEvent.allDay, areaId: schema.projectEvent.areaId }).from(schema.projectEvent).where(eq(schema.projectEvent.id, id));
    return e ?? null;
  };
  const hhmm = (d: Date, zone: string) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(d);
  for (const r of part.runSheets) {
    const e = await eventOf(r.event);
    const columns = r.columns.map((name) => ({ id: randomUUID().slice(0, 8), name }));
    const colId = new Map(columns.map((x) => [x.name, x.id]));
    const rows = r.rows.map((x) => ({ id: randomUUID().slice(0, 12), kind: x.kind, title: x.title, minutes: x.kind === 'section' ? 0 : x.minutes, fixed: x.fixed ?? null, who: x.who, place: x.place, cue: x.cue, extra: Object.fromEntries(Object.entries(x.extra).map(([k, v]) => [colId.get(k)!, v])) }));
    const start = r.start ?? part.events.find((x) => x.key === r.event)?.startTime ?? (e && !e.allDay && e.startAt ? hhmm(e.startAt, e.timeZone ?? c.zone) : '09:00');
    // ADR 0354: the day relative to the event – kept, so the plan lands on the right day when the event moves
    const base = r.fromEnd ? (e?.endDay ?? e?.startDay) : e?.startDay;
    const day = addDays(base ?? now, r.fromEnd ? 0 : r.dayOffset);
    await tx.insert(schema.runSheet).values({ id: randomUUID(), workspaceId, projectId, areaId: r.area ? (c.maps.area.get(r.area) ?? null) : (e?.areaId ?? null), eventId: e?.id ?? null, dayFrom: e ? (r.fromEnd ? 'end' : 'start') : null, dayOffset: r.fromEnd ? 0 : r.dayOffset, title: r.title, day, start, timeZone: c.zone, rows, columns, createdBy: c.actor.id });
  }
  for (const m of part.materialLists) {
    const e = await eventOf(m.event);
    const rows = m.rows.map((x) => ({ id: randomUUID().slice(0, 12), name: x.name, qty: x.qty, group: x.group, supplier: x.supplier, note: x.note }));
    await tx.insert(schema.materialList).values({ id: randomUUID(), workspaceId, projectId, areaId: m.area ? (c.maps.area.get(m.area) ?? null) : (e?.areaId ?? null), eventId: e?.id ?? null, title: m.title, outDay: e?.startDay ?? null, backDay: e?.endDay ?? e?.startDay ?? null, rows, createdBy: c.actor.id });
  }
  // ADR 0357: plans with a starting layout (German words like the rest of the template)
  for (const f of part.floorPlans) {
    const e = await eventOf(f.event);
    const elements = presetElements(f.preset, GERMAN_PRESET_WORDS, () => randomUUID().slice(0, 8));
    await tx.insert(schema.projectPlan).values({ id: randomUUID(), workspaceId, projectId, areaId: f.area ? (c.maps.area.get(f.area) ?? null) : (e?.areaId ?? null), eventId: e?.id ?? null, title: f.title, notes: f.notes, elements, createdBy: c.actor.id });
  }
  for (const g of part.guestLists) {
    const e = await eventOf(g.event);
    if (!e) continue;
    await tx
      .insert(schema.eventSeating)
      .values({ eventId: e.id, workspaceId, projectId, choiceLabel: g.choiceLabel, menus: g.options, fields: g.fields.map((f) => ({ id: randomUUID().slice(0, 8), name: f.name, kind: f.kind })), tables: g.tables.map((t) => ({ id: randomUUID().slice(0, 8), name: t.name, seats: t.seats, shape: t.shape, note: t.note })) })
      .onConflictDoNothing();
  }
}

async function materializeContent(c: Ctx, part: Pick<Blueprint, 'areas' | 'lists' | 'folders' | 'tasks' | 'pages' | 'links' | 'events' | 'budget' | 'resources' | 'goals' | 'risks' | 'topics' | 'runSheets' | 'materialLists' | 'guestLists' | 'floorPlans'>): Promise<{ tasks: number }> {
  const { tx, workspaceId, projectId } = c;
  const now = today();
  if (part.areas.length) {
    const pos = keysBetween(null, null, part.areas.length);
    for (const [i, a] of part.areas.entries()) {
      const id = randomUUID();
      c.maps.area.set(a.key, id);
      await tx.insert(area).values({ id, workspaceId, projectId, parentId: null, name: a.name, position: pos[i]!, visibility: a.visibility === 'team' ? 'team' : 'project', createdBy: c.actor.id });
      // Wer anlegt, leitet die Bereiche (wie beim Duplizieren) – Teambereiche sieht sonst niemand
      await tx.insert(areaMember).values({ areaId: id, projectId, userId: c.actor.id, role: 'lead' });
    }
  }
  if (part.lists.length) {
    const last = (await tx.select({ p: taskList.position }).from(taskList).where(eq(taskList.projectId, projectId)).orderBy(asc(taskList.position))).pop()?.p ?? null;
    const pos = keysBetween(last, null, part.lists.length);
    for (const [i, l] of part.lists.entries()) {
      const id = randomUUID();
      c.maps.list.set(l.key, id);
      await tx.insert(taskList).values({ id, workspaceId, projectId, name: l.name, position: pos[i]!, areaId: l.area ? c.maps.area.get(l.area)! : null });
      if (!c.defaultList && !l.area) c.defaultList = id;
      if (l.sections?.length) {
        const sp = keysBetween(null, null, l.sections.length);
        for (const [j, x] of l.sections.entries()) {
          const sid = randomUUID();
          c.maps.section.set(`${l.key}/${x.key}`, sid);
          await tx.insert(schema.section).values({ id: sid, workspaceId, projectId, listId: id, name: x.name, position: sp[j]! });
        }
      }
    }
  }
  if (!c.defaultList) {
    const [first] = await tx.select({ id: taskList.id, areaId: taskList.areaId }).from(taskList).where(and(eq(taskList.projectId, projectId), isNull(taskList.archivedAt))).orderBy(asc(taskList.position));
    c.defaultList = first?.id ?? null;
  }
  for (const f of part.folders) {
    const id = randomUUID();
    c.maps.folder.set(f.key, id);
    await tx.insert(folder).values({ id, workspaceId, projectId, parentId: null, areaId: f.area ? c.maps.area.get(f.area)! : null, name: f.name, createdBy: c.actor.id });
  }
  // ADR 0074: Termine – mit gesetztem Stichtag geplant, sonst Entwurf; die Regel bleibt am Termin. ADR 0118: vor den
  // Aufgaben, damit Vorbereitungen ihren Termin kennen
  for (const e of part.events) {
    const id = randomUUID();
    c.maps.event.set(e.key, id);
    const rule = { start: e.start, ...(e.end ? { end: e.end } : {}), ...(e.startTime && e.endTime ? { startTime: e.startTime, endTime: e.endTime } : {}) };
    const cols = schedule.columnsFromRule(rule, c.anchors, now, c.isHoliday, c.zone);
    await tx.insert(schema.projectEvent).values({ id, workspaceId, projectId, areaId: e.area ? (c.maps.area.get(e.area) ?? null) : null, title: e.title, ...cols, location: e.location ?? null, anchorRule: rule, createdBy: c.actor.id });
  }
  await materializePlans(c, part, now);
  // Aufgaben (Reihenfolge wie im Manifest), Unteraufgaben, Checklisten, Zuständige aus Rollen
  const listPos = new Map<string, string | null>();
  for (const t of part.tasks) {
    const listId = t.list ? c.maps.list.get(t.list) ?? null : c.defaultList;
    if (!listId) throw unprocessable('Für diese Aufgabe gibt es keine Liste.');
    if (!listPos.has(listId)) listPos.set(listId, (await tx.select({ p: task.position }).from(task).where(eq(task.listId, listId)).orderBy(asc(task.position))).pop()?.p ?? null);
    const [position] = keysBetween(listPos.get(listId)!, null, 1);
    listPos.set(listId, position!);
    // ADR 0118: Vorbereitung am Termin – Frist aus dem Terminbeginn, Bindung bleibt auch ohne Datum (folgt beim Datum)
    const boundEvent = t.bind && t.due ? c.maps.event.get(t.bind) : undefined;
    const evStart = boundEvent ? (part.events.find((e) => e.key === t.bind) ?? c.bp.events.find((e) => e.key === t.bind))?.start : undefined;
    const binding = boundEvent && evStart ? { eventId: boundEvent, offset: t.due!.offset - evStart.offset, unit: t.due!.unit } : null;
    const due = t.onDate ? nextOnDate(now, t.onDate) : dateOf(t.due, c.anchors, c.isHoliday);
    const start = dateOf(t.start, c.anchors, c.isHoliday);
    const id = randomUUID();
    c.maps.task.set(t.key, id);
    // ADR 0121: Materialordner sind jetzt eine direkt öffnende Beziehung (unten) – kein Texthinweis mehr
    const description = t.description || null;
    const anchorRule = t.due || t.start ? { ...(t.due ? { due: t.due } : {}), ...(t.start ? { start: t.start } : {}) } : null;
    await tx.insert(task).values({
      id,
      workspaceId,
      projectId,
      listId,
      title: t.title,
      description,
      statusId: c.openStatus,
      // keine Fristen in der Vergangenheit: der Plan bleibt in `anchor_rule` erhalten
      dueDate: due && due >= now ? due : null,
      startDate: start && start >= now ? start : null,
      milestone: !!t.milestone,
      position: position!,
      createdBy: c.actor.id,
      roleKey: t.role ?? null,
      anchorRule,
      eventBinding: binding,
      sectionId: t.section && t.list ? (c.maps.section.get(`${t.list}/${t.section}`) ?? null) : null,
      priority: t.priority ?? null,
      repeat: t.repeat ?? null,
      fields: Object.fromEntries(Object.entries(t.fields ?? {}).flatMap(([k, v]) => (c.maps.field.has(k) ? [[c.maps.field.get(k)!, v]] : []))),
    });
    const labelIds = (t.labels ?? []).map((k) => c.maps.label.get(k)).filter((x): x is string => !!x);
    if (labelIds.length) await tx.insert(schema.taskLabel).values(labelIds.map((labelId) => ({ projectId, taskId: id, labelId })));
    const [listRow] = await tx.select({ areaId: taskList.areaId }).from(taskList).where(eq(taskList.id, listId));
    const owners = t.role ? (c.roles[t.role] ? [c.roles[t.role]!] : (c.roleTeams[t.role] ?? [])) : [];
    for (const owner of owners) if (await seesArea(c, owner, listRow?.areaId ?? null)) await tx.insert(taskAssignee).values({ projectId, taskId: id, userId: owner }).onConflictDoNothing();
    // ADR 0377: Aufgaben aus Vorlagen melden sich mit Herkunft „Vorlage“ (greift nur, wenn eine Regel das angehakt hat)
    await signalCreated(tx, { workspaceId, projectId, actor: c.actor }, id, 'template');
    for (const [i, s] of (t.subtasks ?? []).entries()) {
      const [sp] = keysBetween(null, null, (t.subtasks ?? []).length).slice(i, i + 1);
      await tx.insert(task).values({ workspaceId, projectId, listId, parentId: id, title: s, statusId: c.openStatus, position: sp!, createdBy: c.actor.id });
    }
    if (t.checklist?.length) {
      const pos = keysBetween(null, null, t.checklist.length);
      await tx.insert(checklistItem).values(t.checklist.map((text, i) => ({ workspaceId, projectId, taskId: id, text, done: false, position: pos[i]! })));
    }
  }
  // ADR 0172: Boardposition je Status in Listenreihenfolge
  await fillBoard(tx, projectId);
  for (const t of part.tasks)
    for (const d of t.dependsOn ?? []) {
      const on = c.maps.task.get(d);
      if (on) await tx.insert(taskDependency).values({ projectId, taskId: c.maps.task.get(t.key)!, dependsOnId: on }).onConflictDoNothing();
    }
  // Notizen mit Inhalt
  if (part.pages.length) {
    const last = (await tx.select({ p: docPage.position }).from(docPage).where(and(eq(docPage.projectId, projectId), isNull(docPage.parentId))).orderBy(asc(docPage.position))).pop()?.p ?? null;
    const pos = keysBetween(last, null, part.pages.length);
    for (const [i, p] of part.pages.entries()) {
      const id = randomUUID();
      c.maps.page.set(p.key, id);
      await tx.insert(docPage).values({ id, workspaceId, projectId, parentId: null, title: p.title, areaId: p.area ? c.maps.area.get(p.area)! : null, position: pos[i]!, createdBy: c.actor.id, updatedBy: c.actor.id });
      const json = p.format === 'markdown' ? markdownToJson(`# ${p.title}\n\n${p.body}`, () => {}) : bodyToJson(p.title, p.body);
      await tx.insert(docContent).values({ pageId: id, projectId, docId: randomUUID(), state: Buffer.from(jsonToState(json)), html: jsonToHtml(json), text: jsonToText(json) });
    }
  }
  // ADR 0087: Fachwerkzeuge – nur Struktur (Positionen ohne Betrag, Ressourcen, Ziele/Risiken); nichts wird gebucht
  const areaOfKey = (k?: string) => (k ? (c.maps.area.get(k) ?? null) : null);
  for (const b of part.budget) {
    const id = randomUUID();
    c.maps.budget.set(b.key, id);
    await tx.insert(schema.budgetLine).values({ id, workspaceId, projectId, areaId: areaOfKey(b.area), title: b.title, category: b.category ?? null, planCents: 0, createdBy: c.actor.id });
  }
  for (const r of part.resources)
    await tx.insert(schema.projectResource).values({ id: randomUUID(), workspaceId, projectId, areaId: areaOfKey(r.area), name: r.name, kind: r.kind, units: r.units, bufferMinutes: r.bufferMinutes, createdBy: c.actor.id });
  for (const g of part.goals) {
    const id = randomUUID();
    c.maps.goal.set(g.key, id);
    await tx.insert(schema.projectGoal).values({ id, workspaceId, projectId, areaId: areaOfKey(g.area), title: g.title, criterion: g.criterion ?? null, unit: g.unit ?? null, createdBy: c.actor.id });
  }
  for (const r of part.risks) {
    const id = randomUUID();
    c.maps.risk.set(r.key, id);
    await tx.insert(schema.projectRisk).values({ id, workspaceId, projectId, areaId: areaOfKey(r.area), title: r.title, cause: r.cause ?? null, event: r.event ?? null, impact: r.impact ?? null, probability: r.probability, severity: r.severity, createdBy: c.actor.id });
    await tx.insert(schema.riskReview).values({ riskId: id, probability: r.probability, severity: r.severity, state: 'open', note: 'Ersteinschätzung aus der Vorlage', reviewedBy: c.actor.id });
  }
  // 0.98: Gesprächsentwürfe – neue Themen der anlegenden Person (keine nachgebildeten Verläufe, keine Erwähnungen)
  for (const tp of part.topics)
    await tx.insert(schema.talkTopic).values({ id: randomUUID(), workspaceId, projectId, title: tp.title, body: tp.body, authorId: c.actor.id, lastAuthorId: c.actor.id, areaId: areaOfKey(tp.area), decisionNeeded: !!tp.decision });
  // ADR 0118: gebundene Vorbereitungen erzählen ihre Herkunft („Vorbereitung für“ den Termin)
  const prepLinks = part.tasks.filter((t) => t.bind && c.maps.event.has(t.bind)).map((t) => ({ from: { kind: 'event' as const, key: t.bind! }, to: { kind: 'task' as const, key: t.key }, origin: true, meaning: 'prep' as const }));
  // Beziehungen (Ordner sind Material in der Aufgabenbeschreibung, keine Verknüpfungsart)
  for (const l of [...prepLinks, ...part.links]) {
    const idOf = (r: { kind: 'task' | 'page' | 'folder' | 'event' | 'goal' | 'risk' | 'budget'; key: string }) => (r.kind === 'task' ? c.maps.task.get(r.key) : r.kind === 'event' ? c.maps.event.get(r.key) : r.kind === 'goal' ? c.maps.goal.get(r.key) : r.kind === 'risk' ? c.maps.risk.get(r.key) : r.kind === 'budget' ? c.maps.budget.get(r.key) : r.kind === 'folder' ? c.maps.folder.get(r.key) : c.maps.page.get(r.key));
    const from = { kind: l.from.kind, id: idOf(l.from)! };
    const to = { kind: l.to.kind, id: idOf(l.to)! };
    // nachträglich ergänzte Bausteine kennen die Inhalte des Grundpakets nicht – solche Beziehungen entfallen
    if (!from.id || !to.id) continue;
    const swap = !(`${from.kind}:${from.id}` < `${to.kind}:${to.id}`);
    const [a, b] = swap ? [to, from] : [from, to];
    const origin = l.origin ? (swap ? 'b' : 'a') : null;
    await tx.insert(contentLink).values({ workspaceId, projectId, aKind: a.kind, aId: a.id, bKind: b.kind, bId: b.id, origin, meaning: l.meaning ?? null, createdBy: c.actor.id }).onConflictDoNothing();
  }
  return { tasks: part.tasks.length };
}

/** 0.98 (ADR 0098): Labels und eigene Felder der Vorlage – vor den Aufgaben, damit Werte und Labels gleich sitzen */
async function structure(c: Ctx) {
  const { tx, workspaceId, projectId, bp } = c;
  for (const l of bp.labels) {
    const id = randomUUID();
    c.maps.label.set(l.key, id);
    await tx.insert(schema.label).values({ id, workspaceId, projectId, name: l.name, color: l.color });
  }
  if (bp.fields.length) {
    const pos = keysBetween(null, null, bp.fields.length);
    for (const [i, f] of bp.fields.entries()) {
      const id = randomUUID();
      c.maps.field.set(f.key, id);
      await tx.insert(schema.customField).values({ id, workspaceId, projectId, name: f.name, kind: f.kind, options: f.options ?? [], position: pos[i]! });
    }
  }
}

/** Ansichten der Vorlage: für alle im Projekt geteilt, Eigentum der anlegenden Person; Schlüssel → neue IDs */
async function views(c: Ctx) {
  for (const v of c.bp.views) {
    const { label: lk, field: fk, ...rest } = v.filters;
    const label = lk ? c.maps.label.get(lk) : undefined;
    const [fKey, fVal] = fk ? (fk.split(':') as [string, string]) : [];
    const field = fKey && c.maps.field.has(fKey) ? `${c.maps.field.get(fKey)}:${fVal}` : undefined;
    const filters: ViewFilters = { ...rest, ...(label ? { label } : {}), ...(field ? { field } : {}) };
    await c.tx.insert(schema.savedView).values({ workspaceId: c.workspaceId, projectId: c.projectId, ownerId: c.actor.id, name: v.name, filters: viewFiltersSchema.parse(filters), shared: true });
  }
}

export async function install(actor: SessionUser, workspaceId: string, key: string, input: InstallBlueprintInput) {
  const bp = blueprint(key);
  const { opId, ...request } = input;
  return runOperation<ProjectDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'blueprint.install', request: { key, contentVersion: bp.contentVersion, ...request } }, 201, async (tx) => {
    const ps = parts(bp, input.modules);
    const people = await rolePeople(tx, workspaceId, bp, input.roles);
    const teams = await roleTeamsOf(tx, workspaceId, bp, input.roleTeams ?? {});
    for (const t of teams.values()) for (const [id, n] of t.people) people.set(id, n);
    for (const k of Object.keys(input.anchors)) if (!bp.anchors.some((a) => a.key === k)) throw unprocessable('Diesen Stichtag gibt es in der Vorlage nicht.', { anchors: [k] });
    const tools = toolsOf(bp, input.modules);
    const settings: ProjectSettings = {
      tools,
      home: bp.home,
      purpose: bp.purpose,
      ...(bp.dataNotice ? { dataNotice: bp.dataNotice } : {}),
      ...(bp.site ? { site: { label: bp.site, address: '', note: '' } } : {}),
      phase: 'planned',
      blueprint: { key: bp.key, contentVersion: bp.contentVersion, modules: [...input.modules] },
      anchors: bp.anchors.map((a) => ({ key: a.key, name: a.name, date: input.anchors[a.key] ?? null })),
      roles: bp.roles.map((r) => ({ key: r.key, name: r.name, userId: input.roles[r.key] ?? null, ...(teams.has(r.key) && !input.roles[r.key] ? { teamId: teams.get(r.key)!.teamId } : {}) })),
      firstStep: bp.firstStep,
      planSteps: planState({ blueprint: { key: bp.key, contentVersion: bp.contentVersion, modules: [...input.modules] } }).steps,
      planModules: planState({ blueprint: { key: bp.key, contentVersion: bp.contentVersion, modules: [...input.modules] } }).modules,
      // ADR 0087: Vorschlag für Freigabeverfahren (letzter Teil mit Stufen gewinnt)
      ...(ps.some((p) => p.approvalSteps.length) ? { approvalPreset: ps.filter((p) => p.approvalSteps.length).at(-1)!.approvalSteps } : {}),
      // Bestandsprüfung W0: R4 „keine öffentlichen Projektlinks“ – nicht nur als Text, sondern als Startzustand
      ...(bp.rights === 'R4' ? { sharing: 'off' as const } : {}),
    };
    const [row] = await tx
      .insert(project)
      .values({ workspaceId, name: input.name, key: await projects.newProjectKey(tx, workspaceId, input.name), color: input.color ?? null, settings, createdBy: actor.id })
      .returning();
    const projectId = row!.id;
    if (bp.coverUrl) await assignProjectCover(tx, workspaceId, projectId, bp.coverUrl);
    const members = new Set<string>([actor.id]);
    await tx.insert(projectMember).values({ workspaceId, projectId, userId: actor.id, role: 'lead' });
    // Fachrolle ≠ Recht: wer eine Rolle übernimmt, wird Mitglied (in der Vorschau angekündigt) – nie Leitung, nie Teambereich
    for (const id of people.keys())
      if (!members.has(id)) {
        await tx.insert(projectMember).values({ workspaceId, projectId, userId: id, role: 'member' });
        members.add(id);
      }
    // Status: aus der Vorlage oder Standard
    const statuses = bp.statuses ?? DEFAULT_STATUSES.map((s) => ({ name: t(s.name), category: s.category }));
    const spos = keysBetween(null, null, statuses.length);
    const inserted = await tx
      .insert(taskStatus)
      .values(statuses.map((s, i) => ({ workspaceId, projectId, name: s.name, category: s.category, position: spos[i]! })))
      .returning({ id: taskStatus.id, category: taskStatus.category });
    const openStatus = inserted.find((s) => s.category === 'open')!.id;
    // ohne eigene Listen: die unsichtbare erste Liste (Regel R6)
    if (!ps.some((p) => p.lists.length)) await tx.insert(taskList).values({ workspaceId, projectId, name: null, position: keysBetween(null, null, 1)[0]! });
    const c: Ctx = { tx, bp, workspaceId, projectId, actor, anchors: input.anchors, roles: input.roles, roleTeams: Object.fromEntries([...teams].filter(([k]) => !input.roles[k]).map(([k, t]) => [k, [...t.people.keys()]])), members, maps: { area: new Map(), list: new Map(), section: new Map(), label: new Map(), field: new Map(), folder: new Map(), task: new Map(), page: new Map(), event: new Map(), goal: new Map(), risk: new Map(), form: new Map(), budget: new Map() }, defaultList: null, openStatus, ...(await calendarOf(workspaceId)) };
    await structure(c);
    for (const p of ps) await materialize(c, p);
    await views(c);
    if (bp.pins.length) await tx.insert(projectPin).values(bp.pins.map((p) => ({ workspaceId, projectId, kind: 'page' as const, targetId: c.maps.page.get(p.key)!, pinnedBy: actor.id }))).onConflictDoNothing();
    await emitEvent(tx, { scope: { type: 'project', id: projectId }, workspaceId, type: 'project.updated', actorId: actor.id, opId, entityId: projectId, payload: { id: projectId, name: row!.name, key: row!.key, color: row!.color, archived: false, version: row!.version, ...projects.projectSettings(row!) }, meta: { action: 'blueprint-installed', name: `${bp.key} ${bp.name}` } });
    for (const u of members) await notifyMeChanged(tx, u);
    return projects.toProjectDto(row!, 'lead');
  });
}

/* ---------- im Projekt: Plan, Stichtage, Rollen, Bausteine ---------- */

export function projectPlan(row: typeof project.$inferSelect): ProjectPlanDto {
  const s = row.settings ?? {};
  const bp = s.blueprint ? CATALOG.find((b) => b.key === s.blueprint!.key) : undefined;
  return {
    blueprint: s.blueprint && bp ? { key: bp.key, name: bp.name, contentVersion: s.blueprint.contentVersion, latestVersion: bp.contentVersion, changes: bp.contentVersion > s.blueprint.contentVersion ? (bp.changes ?? null) : null } : null,
    anchors: s.anchors ?? [],
    roles: s.roles ?? [],
    modules: s.planModules ? s.planModules.filter(m => !m.archived).map(m => ({ key: m.key, name: m.content.name, summary: m.content.summary, installed: m.installed, bridge: m.content.bridge ?? null, tools: m.content.tools, forms: m.content.forms.length, rules: m.content.rules.length, events: m.content.events.length })) : bp
      ? bp.modules
          .filter((m) => !m.onlyFor || m.onlyFor.includes(s.blueprint!.contentVersion) || s.blueprint!.modules.includes(m.key))
          .map((m) => ({ key: m.key, name: m.name, summary: m.summary, installed: s.blueprint!.modules.includes(m.key), bridge: m.bridge ?? null, tools: m.tools, forms: m.forms.length, rules: m.rules.length, events: m.events.length }))
      : [],
    firstStep: s.firstStep ?? null,
    // F03: Werkzeuge installierter Bausteine, die im Projekt fehlen (ältere Installationen) – nur angeboten, nie still zugeschaltet
    // ADR 0118: Grundwerkzeuge nur der eigenen Fassung – eine ältere Fassung bekommt keine Werkzeuge einer neueren nahegelegt
    missingTools: bp && s.blueprint ? toolsOf(s.blueprint.contentVersion === bp.contentVersion ? bp : { ...bp, tools: [] }, s.blueprint.modules).filter((t) => !(s.tools ?? []).includes(t)) : [],
    version: row.version,
    // ADR 0171: Arbeitsweg nur, wenn die installierte Fassung die aktuelle ist (ältere Projekte bleiben unverändert)
    workpath: s.planSteps ? s.planSteps.map(({ title, tool, creates, separate, manual }) => ({ title, tool, creates, ...(separate ? { separate } : {}), ...(manual ? { manual } : {}) })) : bp && s.blueprint && s.blueprint.contentVersion === bp.contentVersion ? bp.workpath : [],
  };
}

/**
 * ADR 0121: Einrichtungsschritte eines Vorlagenprojekts – Stichtage, Rollen, fehlende Werkzeuge, Formular-Entwürfe und
 * pausierte Regeln der Vorlage (über Titel/Name aus Grundpaket und installierten Bausteinen erkannt). Nur Leitung.
 */
export async function setupSteps(row: typeof project.$inferSelect): Promise<SetupStepDto[]> {
  const s = row.settings ?? {};
  const bp = s.blueprint ? CATALOG.find((b) => b.key === s.blueprint!.key) : undefined;
  if (!s.blueprint) return [];
  const out: SetupStepDto[] = [];
  for (const a of s.anchors ?? []) if (!a.archived) out.push({ kind: 'anchor', key: a.key, label: a.name, done: !!a.date });
  for (const r of s.roles ?? []) if (!r.archived) out.push({ kind: 'role', key: r.key, label: r.name, done: !!(r.userId || r.teamId) });
  const missing = projectPlan(row).missingTools;
  if (missing.length) out.push({ kind: 'tools', key: 'tools', label: missing.join(', '), done: false });
  if (bp) {
    const parts = [bp, ...bp.modules.filter((m) => s.blueprint!.modules.includes(m.key))];
    const formTitles = new Set(parts.flatMap((p) => p.forms.map((f) => f.title)));
    const ruleNames = new Set(parts.flatMap((p) => p.rules.map((r) => r.name)));
    if (formTitles.size)
      for (const f of await db.select({ id: schema.intakeForm.id, title: schema.intakeForm.title, state: schema.intakeForm.state }).from(schema.intakeForm).where(eq(schema.intakeForm.projectId, row.id)))
        if (formTitles.has(f.title)) out.push({ kind: 'form', key: f.id, label: f.title, done: f.state === 'open' });
    if (ruleNames.size)
      for (const r of await db.select({ id: schema.automationRule.id, name: schema.automationRule.name, state: schema.automationRule.state }).from(schema.automationRule).where(eq(schema.automationRule.projectId, row.id)))
        if (ruleNames.has(r.name)) out.push({ kind: 'rule', key: r.id, label: r.name, done: r.state === 'active' });
  }
  return out;
}

/** Wirkung eines neuen Stichtags: berechnete Termine ändern sich, von Hand gesetzte bleiben (Vorschau = Ergebnis) */
async function anchorShift(q: Tx | typeof db, row: typeof project.$inferSelect, key: string, date: string | null): Promise<AnchorShiftDto> {
  const { isHoliday } = await calendarOf(row.workspaceId);
  const old = Object.fromEntries((row.settings?.anchors ?? []).map((a) => [a.key, a.date]));
  if (!(key in old)) throw notFound('Diesen Stichtag gibt es nicht.');
  const next = { ...old, [key]: date };
  const now = today();
  const rows = await q.select().from(task).where(and(eq(task.projectId, row.id), isNull(task.archivedAt), isNull(task.completedAt), sql`${task.anchorRule} is not null`));
  const out: AnchorShiftDto = { changes: [], fixed: [], past: [] };
  for (const t of rows) {
    for (const field of ['due', 'start'] as const) {
      const rule = t.anchorRule?.[field];
      if (!rule || rule.anchor !== key) continue;
      // ADR 0118: an einen Termin gebundene Fristen folgen dem Termin (unten), nicht dem Stichtag
      if (field === 'due' && t.eventBinding) continue;
      const current = field === 'due' ? t.dueDate : t.startDate;
      const before = dateOf(rule, old, isHoliday);
      const expectedBefore = before && before >= now ? before : null;
      // von Hand gesetzt = weicht vom bisher berechneten Termin ab (auch: gesetzt, obwohl der Stichtag fehlte)
      if (current !== expectedBefore && current !== before) {
        out.fixed.push({ taskId: t.id, title: t.title, date: current, field });
        continue;
      }
      const after = dateOf(rule, next, isHoliday);
      if (after && after < now) {
        out.past.push({ taskId: t.id, title: t.title, date: after });
        if (current !== null) out.changes.push({ taskId: t.id, title: t.title, from: current, to: null, field });
        continue;
      }
      if (after !== current) out.changes.push({ taskId: t.id, title: t.title, from: current, to: after, field });
    }
  }
  // ADR 0074: Termine aus Vorlagen-Regeln wandern mit, von Hand verschobene bleiben
  out.events = [];
  out.eventsFixed = [];
  for (const e of await schedule.rulesFor(q, row.id, key)) {
    if (schedule.movedByHand(e, e.anchorRule!, old, now, isHoliday)) {
      out.eventsFixed.push({ eventId: e.id, title: e.title, date: e.startDay });
      continue;
    }
    const after = schedule.whenFromRule(e.anchorRule!, next, now, isHoliday);
    const to = after?.startDay ?? null;
    // auch das Ende zählt (z. B. Messeende verschoben, Beginn bleibt)
    if (to !== e.startDay || (after?.endDay ?? null) !== (e.endDay ?? null)) out.events.push({ eventId: e.id, title: e.title, from: e.startDay, to });
    // ADR 0118: an den Termin gebundene Vorbereitungen wandern mit – Vorschau nennt sie, Übernehmen setzt sie
    if (to && to !== e.startDay)
      for (const b of await shiftBoundTasks(q as Tx, { workspaceId: row.workspaceId, projectId: row.id, actor: { id: '' } } as never, null, e.id, to, true))
        if (!out.changes.some((x) => x.taskId === b.taskId && x.field === 'due')) out.changes.push({ taskId: b.taskId, title: b.title, from: b.from, to: b.to, field: 'due' });
  }
  return out;
}

export async function previewAnchor(ctx: Pctx, key: string, date: string | null): Promise<AnchorShiftDto> {
  const row = await projects.getProject(db, ctx.projectId);
  if (!row) throw notFound();
  return visibleAnchorShift(db, ctx, await anchorShift(db, row, key, date));
}

type Pctx = { actor: SessionUser; workspaceId: string; projectId: string };

/** Global date rules may include private tasks; their titles/IDs never belong in another lead's preview. */
async function visibleAnchorShift(q: Tx | typeof db, ctx: Pctx, shift: AnchorShiftDto): Promise<AnchorShiftDto> {
  const access = await accessFor(q, ctx.projectId, ctx.actor.id, 'lead');
  const ids = [...shift.changes, ...shift.fixed, ...shift.past].map(x => x.taskId);
  const eventIds = [...(shift.events ?? []), ...(shift.eventsFixed ?? [])].map(x => x.eventId);
  const tasks = new Set(ids.length ? (await q.select({ id: task.id, areaId: task.areaId }).from(task).where(and(eq(task.projectId, ctx.projectId), inArray(task.id, ids)))).filter(x => seesStructure(access, x.areaId)).map(x => x.id) : []);
  const events = new Set(eventIds.length ? (await q.select({ id: projectEvent.id, areaId: projectEvent.areaId }).from(projectEvent).where(and(eq(projectEvent.projectId, ctx.projectId), inArray(projectEvent.id, eventIds)))).filter(x => seesStructure(toolAccess(access, 'events'), x.areaId)).map(x => x.id) : []);
  return { changes: shift.changes.filter(x => tasks.has(x.taskId)), fixed: shift.fixed.filter(x => tasks.has(x.taskId)), past: shift.past.filter(x => tasks.has(x.taskId)), events: shift.events?.filter(x => events.has(x.eventId)), eventsFixed: shift.eventsFixed?.filter(x => events.has(x.eventId)) };
}

export async function setAnchor(ctx: Pctx, key: string, input: { opId: string; expectedVersion: number; date: string | null }) {
  return runOperation<{ plan: ProjectPlanDto; shift: AnchorShiftDto }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.anchor', request: { projectId: ctx.projectId, key, date: input.date, expectedVersion: input.expectedVersion } }, 200, async (tx) => {
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(projectPlan(row));
    const shift = await anchorShift(tx, row, key, input.date);
    for (const ch of shift.changes) {
      const [t] = await tx.select().from(task).where(eq(task.id, ch.taskId)).for('update');
      if (!t) continue;
      await tx
        .update(task)
        .set({ ...(ch.field === 'due' ? { dueDate: ch.to } : { startDate: ch.to }), version: t.version + 1, updatedAt: new Date() })
        .where(eq(task.id, ch.taskId));
    }
    if (shift.events?.length) {
      const next = { ...Object.fromEntries((row.settings?.anchors ?? []).map((a) => [a.key, a.date])), [key]: input.date };
      for (const ch of shift.events) {
        const [e] = await tx.select().from(projectEvent).where(eq(projectEvent.id, ch.eventId)).for('update');
        if (e) await schedule.applyRule(tx, { workspaceId: row.workspaceId, projectId: row.id, actor: ctx.actor }, input.opId, e, next, today());
      }
    }
    const settings: ProjectSettings = { ...(row.settings ?? {}), anchors: (row.settings?.anchors ?? []).map((a) => (a.key === key ? { ...a, date: input.date } : a)) };
    const [updated] = await tx.update(project).set({ settings, version: row.version + 1 }).where(eq(project.id, row.id)).returning();
    const name = (row.settings?.anchors ?? []).find((a) => a.key === key)?.name ?? key;
    await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'project.updated', actorId: ctx.actor.id, opId: input.opId, entityId: row.id, payload: { id: row.id, name: updated!.name, key: updated!.key, color: updated!.color, archived: !!updated!.archivedAt, version: updated!.version, ...projects.projectSettings(updated!) }, meta: { action: 'anchor-set', name: `${name}: ${input.date ?? 'offen'} · ${shift.changes.length + (shift.events?.length ?? 0)} Termine` } });
    // Aufgaben gezielt neu laden (eine Änderung, viele Aufgaben – wie list.merged)
    if (shift.changes.length) await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'list.merged', actorId: ctx.actor.id, opId: input.opId, area: null, payload: { projectId: row.id } });
    return { plan: projectPlan(updated!), shift: await visibleAnchorShift(tx, ctx, shift) };
  });
}

/**
 * Rolle besetzen: offene Aufgaben dieser Rolle ohne Zuständige bekommen die Person – bzw. (ADR 0103) die Mitglieder des
 * Teams, die im Projekt sind. Nur wer den Bereich sieht; Rechte ändern sich nie (Teammitglieder außerhalb des Projekts
 * werden nicht hinzugefügt, sondern gezählt).
 */
export async function setRole(ctx: Pctx, key: string, input: { opId: string; expectedVersion: number; userId: string | null; teamId?: string | null }) {
  return runOperation<{ plan: ProjectPlanDto; assigned: number; outside?: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.role', request: { projectId: ctx.projectId, key, userId: input.userId, teamId: input.teamId ?? null, expectedVersion: input.expectedVersion } }, 200, async (tx) => {
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict(projectPlan(row));
    const roles = row.settings?.roles ?? [];
    if (!roles.some((r) => r.key === key && !r.archived)) throw notFound('Diese Rolle gibt es nicht.');
    let assigned = 0;
    let outside = 0;
    let people: string[] = [];
    let label = '';
    if (input.userId) {
      const m = await projects.membership(tx, row.id, input.userId);
      if (!m || m.role === 'guest') throw unprocessable('Rollen übernehmen Mitglieder des Projekts. Lade die Person zuerst ins Projekt ein.', { userId: ['kein Mitglied'] });
      people = [input.userId];
    } else if (input.teamId) {
      const t = await teamPeople(tx, row.workspaceId, input.teamId);
      label = t.name;
      const ids = [...t.people.keys()];
      const inProject = ids.length ? await tx.select({ id: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, row.id), inArray(projectMember.userId, ids), sql`${projectMember.role} <> 'guest'`)) : [];
      people = inProject.map((x) => x.id);
      outside = ids.length - people.length;
    }
    if (people.length) {
      const open = await tx
        .select({ id: task.id, areaId: task.areaId })
        .from(task)
        .where(and(eq(task.projectId, row.id), eq(task.roleKey, key), isNull(task.completedAt), isNull(task.archivedAt), sql`not exists (select 1 from ${taskAssignee} a where a.task_id = "task"."id")`));
      const access = new Map<string, Awaited<ReturnType<typeof accessFor>>>();
      for (const uid of people) access.set(uid, await accessFor(tx, row.id, uid, (await projects.membership(tx, row.id, uid))!.role));
      for (const t of open) {
        let any = false;
        for (const uid of people)
          if (seesStructure(access.get(uid)!, t.areaId)) {
            await tx.insert(taskAssignee).values({ projectId: row.id, taskId: t.id, userId: uid }).onConflictDoNothing();
            any = true;
          }
        if (any) assigned++;
      }
    }
    const settings: ProjectSettings = { ...(row.settings ?? {}), roles: roles.map((r) => (r.key === key ? { ...r, userId: input.userId, teamId: input.userId ? null : (input.teamId ?? null) } : r)) };
    const [updated] = await tx.update(project).set({ settings, version: row.version + 1 }).where(eq(project.id, row.id)).returning();
    const roleName = roles.find((r) => r.key === key)!.name;
    await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'project.updated', actorId: ctx.actor.id, opId: input.opId, entityId: row.id, payload: { id: row.id, name: updated!.name, key: updated!.key, color: updated!.color, archived: !!updated!.archivedAt, version: updated!.version, ...projects.projectSettings(updated!) }, meta: { action: 'role-set', name: `${roleName}${label ? ` → Team „${label}“` : ''} · ${assigned} Aufgaben` } });
    if (assigned) await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'list.merged', actorId: ctx.actor.id, opId: input.opId, area: null, payload: { projectId: row.id } });
    for (const uid of people) await notifyMeChanged(tx, uid);
    return { plan: projectPlan(updated!), assigned, ...(input.teamId ? { outside } : {}) };
  });
}

/** G13: Baustein der Vorlage nachträglich ergänzen – nur einmal, Stichtage und Rollen wie im Projekt */
/** F03: fehlende Werkzeuge installierter Bausteine zuschalten (nur auf Wunsch der Leitung; Rechte ändern sich nicht) */
export async function repairTools(ctx: Pctx, opId: string) {
  return runOperation<ProjectPlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.tools-repair', request: { projectId: ctx.projectId } }, 200, async (tx) => {
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    const s = row.settings ?? {};
    const bp = s.blueprint ? CATALOG.find((b) => b.key === s.blueprint!.key) : undefined;
    if (!bp) throw notFound('Dieses Projekt stammt aus keiner Vorlage.');
    const missing = toolsOf(s.blueprint!.contentVersion === bp.contentVersion ? bp : { ...bp, tools: [] }, s.blueprint!.modules).filter((t) => !(s.tools ?? []).includes(t));
    if (!missing.length) return projectPlan(row);
    const settings: ProjectSettings = { ...s, tools: [...(s.tools ?? []), ...missing] };
    const [updated] = await tx.update(project).set({ settings, version: row.version + 1 }).where(eq(project.id, row.id)).returning();
    await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'project.updated', actorId: ctx.actor.id, opId, entityId: row.id, payload: { id: row.id, name: updated!.name, key: updated!.key, color: updated!.color, archived: !!updated!.archivedAt, version: updated!.version, ...projects.projectSettings(updated!) }, meta: { action: 'tools-repaired', name: missing.join(', ') } });
    return projectPlan(updated!);
  });
}

export async function addModule(ctx: Pctx, moduleKey: string, opId: string, expectedVersion?: number) {
  return runOperation<ProjectPlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'project.module', request: { projectId: ctx.projectId, moduleKey, ...(expectedVersion === undefined ? {} : { expectedVersion }) } }, 200, async tx => {
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (expectedVersion !== undefined && row.version !== expectedVersion) throw versionConflict(projectPlan(row));
    return insertModule(tx, ctx, row, moduleKey, opId);
  });
}

/** Shared materialization inside the caller's operation: bindings and content commit together. */
export async function insertModule(tx: Tx, ctx: Pctx, row: typeof project.$inferSelect, moduleKey: string, opId: string, material?: BlueprintModule) {
  if (row.id !== ctx.projectId || row.workspaceId !== ctx.workspaceId) throw notFound();
    const s = row.settings ?? {};
    const owned = s.planModules?.find(m => m.key === moduleKey && !m.archived);
    const original = s.blueprint ? CATALOG.find(b => b.key === s.blueprint!.key) : undefined;
    const bp = owned ? { ...blueprintSchema.parse({ key: 'T00', contentVersion: 1, schemaVersion: 1, name: row.name.slice(0, 80), category: 'team', summary: '', forWhom: '', result: '', purpose: '', rights: 'R1', rightsText: '', firstStep: '', flow: [], acceptance: '' }), ...(original ?? {}), roles: s.roles ?? [], anchors: s.anchors ?? [] } : original;
    const mod = material ?? owned?.content ?? bp?.modules.find(m => m.key === moduleKey);
    if (!bp || !mod) throw notFound('Diesen Baustein gibt es für dieses Projekt nicht.');
    if (!mod.repeatable && (owned ? owned.installed : s.blueprint!.modules.includes(moduleKey))) throw unprocessable('Dieser Baustein ist schon ergänzt.');
    if (!owned && mod.onlyFor && !mod.onlyFor.includes(s.blueprint!.contentVersion)) throw unprocessable('Dieser Baustein ist für Projekte aus einer anderen Fassung der Vorlage gedacht.');
    const openStatus = (await tx.select({ id: taskStatus.id }).from(taskStatus).where(and(eq(taskStatus.projectId, row.id), eq(taskStatus.category, 'open'))).orderBy(asc(taskStatus.position)))[0]!.id;
    const anchors = Object.fromEntries((s.anchors ?? []).map((a) => [a.key, a.date]));
    const roles: Record<string, string | null> = {};
    for (const role of s.roles ?? []) if (role.userId && !role.archived) {
      const pm = await projects.membership(tx, row.id, role.userId);
      const wm = await workspaces.membership(tx, row.workspaceId, role.userId);
      if (pm && pm.role !== 'guest' && wm && !wm.suspended && wm.role !== 'guest') roles[role.key] = role.userId;
    }
    // ADR 0103: Fachrolle → Team: heutige Teammitglieder, die im Projekt sind
    const roleTeams: Record<string, string[]> = {};
    for (const r of s.roles ?? [])
      if (r.teamId && !r.userId) {
        const { people } = await teamPeople(tx, row.workspaceId, r.teamId).catch(() => ({ people: new Map<string, string>() }));
        const inProject = people.size ? await tx.select({ id: projectMember.userId }).from(projectMember).where(and(eq(projectMember.projectId, row.id), inArray(projectMember.userId, [...people.keys()]), sql`${projectMember.role} <> 'guest'`)) : [];
        roleTeams[r.key] = inProject.map((x) => x.id);
      }
    // vorhandene Inhalte des Grundpakets über Namen wiederfinden (Listen/Bereiche der Vorlage)
    const c: Ctx = { tx, bp, workspaceId: row.workspaceId, projectId: row.id, actor: ctx.actor, anchors, roles, roleTeams, members: new Set(), maps: { area: new Map(), list: new Map(), section: new Map(), label: new Map(), field: new Map(), folder: new Map(), task: new Map(), page: new Map(), event: new Map(), goal: new Map(), risk: new Map(), form: new Map(), budget: new Map() }, defaultList: null, openStatus, ...(await calendarOf(row.workspaceId)) };
    const areas = await tx.select({ id: area.id, name: area.name }).from(area).where(eq(area.projectId, row.id));
    for (const a of bp.areas) {
      const hit = areas.find((x) => x.name === a.name);
      if (hit) c.maps.area.set(a.key, hit.id);
    }
    const lists = await tx.select({ id: taskList.id, name: taskList.name }).from(taskList).where(and(eq(taskList.projectId, row.id), isNull(taskList.archivedAt)));
    for (const l of bp.lists) {
      const hit = lists.find((x) => x.name === l.name);
      if (hit) c.maps.list.set(l.key, hit.id);
    }
    // Labels/Felder/Abschnitte der Vorlage über Namen wiederfinden – fehlt eins, entfällt nur die Zuordnung
    const labels = await tx.select({ id: schema.label.id, name: schema.label.name }).from(schema.label).where(eq(schema.label.projectId, row.id));
    for (const l of bp.labels) {
      const hit = labels.find((x) => x.name === l.name);
      if (hit) c.maps.label.set(l.key, hit.id);
    }
    const fields = await tx.select({ id: schema.customField.id, name: schema.customField.name, kind: schema.customField.kind }).from(schema.customField).where(eq(schema.customField.projectId, row.id));
    for (const f of bp.fields) {
      const hit = fields.find((x) => x.name === f.name && x.kind === f.kind);
      if (hit) c.maps.field.set(f.key, hit.id);
    }
    const sections = await tx.select({ id: schema.section.id, name: schema.section.name, listId: schema.section.listId }).from(schema.section).where(eq(schema.section.projectId, row.id));
    for (const l of bp.lists)
      for (const x of l.sections ?? []) {
        const hit = sections.find((y) => y.listId === c.maps.list.get(l.key) && y.name === x.name);
        if (hit) c.maps.section.set(`${l.key}/${x.key}`, hit.id);
      }
    const ownAreas = new Set(mod.areas.map((x) => x.key));
    const ownLists = new Set(mod.lists.map((x) => x.key));
    const needAreas = [...mod.lists, ...mod.folders, ...mod.pages, ...mod.events, ...mod.budget, ...mod.resources, ...mod.goals, ...mod.risks, ...mod.topics].map((x) => x.area).filter((k): k is string => !!k && !ownAreas.has(k) && !c.maps.area.has(k));
    const needLists = mod.tasks.map((t) => t.list).filter((k): k is string => !!k && !ownLists.has(k) && !c.maps.list.has(k));
    if (needAreas.length || needLists.length) throw unprocessable('Dieser Baustein braucht Bereiche oder Listen, die es im Projekt nicht mehr gibt.', { missing: [...needAreas, ...needLists] });
    await materialize(c, mod);
    // Werkzeuge des Bausteins zuschalten (in der Vorschau genannt) – Reihenfolge ergänzt toolOrder
    const tools = [...new Set([...(s.tools ?? []), ...mod.tools])];
    const settings: ProjectSettings = { ...s, tools, ...(s.blueprint ? { blueprint: { ...s.blueprint, modules: [...new Set([...s.blueprint.modules, moduleKey])] } } : {}), ...(s.planModules ? { planModules: s.planModules.map(m => m.key === moduleKey ? { ...m, installed: true, runs: (m.runs ?? (m.installed ? 1 : 0)) + 1 } : m) } : {}), ...(mod.approvalSteps.length ? { approvalPreset: mod.approvalSteps } : {}) };
    const [updated] = await tx.update(project).set({ settings, version: row.version + 1 }).where(eq(project.id, row.id)).returning();
    await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'project.updated', actorId: ctx.actor.id, opId, entityId: row.id, payload: { id: row.id, name: updated!.name, key: updated!.key, color: updated!.color, archived: !!updated!.archivedAt, version: updated!.version, ...projects.projectSettings(updated!) }, meta: { action: 'module-added', name: mod.name } });
    await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, type: 'list.merged', actorId: ctx.actor.id, opId, area: null, payload: { projectId: row.id } });
    return projectPlan(updated!);
}
