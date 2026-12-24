import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { keyBetween, PositionCollisionError } from '@werft/domain';
import { AREA_MAX_DEPTH, type AreaDto, type AreaRole } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import type { ProjectCtx } from '../tasks/service.js';
import { ctxSeesStructure, seesStructure, emitAccessChanged, stageOf, type Access } from '../access/service.js';

/**
 * Bereiche und Teams (Paket P14). Verwalten darf die Projektleitung und die Bereichsleitung (des Bereichs selbst
 * oder eines übergeordneten). Inhalte zuordnen dürfen alle im Projekt – das läuft in den jeweiligen Modulen über
 * `assertArea`. Auflösen verschiebt Inhalte und Unterbereiche eine Ebene nach oben (Rückweg, nichts geht verloren).
 */

const { area, areaMember, projectMember } = schema;
type Q = Tx | typeof db;
type Ctx = ProjectCtx & { role: string };
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

/* ---------- Lesen ---------- */

/** Bereiche des Projekts – mit `access` nur die, die die Person sieht (P15) */
export async function areas(q: Q, projectId: string, access?: Access): Promise<AreaDto[]> {
  const rows = (await q.select().from(area).where(eq(area.projectId, projectId)).orderBy(asc(area.position), asc(area.id))).filter((r) => seesStructure(access, r.id));
  if (!rows.length) return [];
  const members = await q
    .select({ areaId: areaMember.areaId, userId: areaMember.userId, role: areaMember.role })
    .from(areaMember)
    .where(eq(areaMember.projectId, projectId))
    .orderBy(asc(areaMember.createdAt));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    parentId: r.parentId,
    name: r.name,
    color: r.color, icon: r.icon,
    position: r.position,
    visibility: r.visibility,
    ...(r.visibility === 'private' ? { ownerId: r.ownerId } : {}),
    members: members.filter((m) => m.areaId === r.id).map((m) => ({ userId: m.userId, role: m.role })),
    version: r.version,
  }));
}

/**
 * Audit 0.36 F01: Auswahl der Bereichsleiste für Sammelansichten (Übersicht, Verlauf). `alle`/leer = ganzes Projekt
 * (undefined), `allgemein` = ohne Bereich (null), sonst Bereich samt Unterbereichen. Unbekannt = leere Menge (nichts).
 * 0.199.0: `<id>!` = nur diese Ebene, ohne Unterbereiche (persönliche Wahl in der Bereichsleiste).
 * Rechte bleiben davon unberührt – die Abfragen filtern zusätzlich mit dem Zugriffsbereich.
 */
export type AreaScope = undefined | null | string[];
export async function areaScope(q: Q, projectId: string, raw: string | undefined): Promise<AreaScope> {
  if (!raw || raw === 'alle') return undefined;
  if (raw === 'allgemein') return null;
  const exact = raw.endsWith('!');
  const param = exact ? raw.slice(0, -1) : raw;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(param)) return [];
  const rows = await q.select({ id: area.id, parentId: area.parentId }).from(area).where(eq(area.projectId, projectId));
  if (!rows.some((r) => r.id === param)) return [];
  if (exact) return [param];
  const out = new Set([param]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) if (r.parentId && out.has(r.parentId) && !out.has(r.id)) (out.add(r.id), (grew = true));
  }
  return [...out];
}

/** SQL-Bedingung „Inhalt liegt im gewählten Bereich“ für eine Bereichsspalte */
export function scopeCondition(scope: AreaScope, col: AnyPgColumn | SQL): SQL | undefined {
  if (scope === undefined) return undefined;
  if (scope === null) return sql`${col} is null`;
  if (!scope.length) return sql`false`;
  return sql`${col} in (${sql.join(scope.map((id) => sql`${id}::uuid`), sql`, `)})`;
}

async function areaDto(q: Q, projectId: string, id: string): Promise<AreaDto> {
  return (await areas(q, projectId)).find((a) => a.id === id)!;
}

/**
 * Für andere Module: gibt es diesen Bereich in diesem Projekt und sieht die Person ihn (P15)? null = Allgemein –
 * gültig, solange die Person „Allgemein“ sieht. Verborgene Bereiche sehen aus wie unbekannte.
 */
export async function assertArea(q: Q, ctx: { projectId: string; access?: Access }, areaId: string | null | undefined): Promise<string | null> {
  const unknown = () => unprocessable('Diesen Bereich gibt es in diesem Projekt nicht.', { areaId: ['unbekannt'] });
  if (!areaId) {
    if (!ctxSeesStructure(ctx, null)) throw unknown();
    return null;
  }
  const [row] = await q.select({ id: area.id }).from(area).where(and(eq(area.projectId, ctx.projectId), eq(area.id, areaId)));
  if (!row || !ctxSeesStructure(ctx, row.id)) throw unknown();
  return row.id;
}

type Row = typeof area.$inferSelect;
async function all(q: Q, projectId: string): Promise<Row[]> {
  return q.select().from(area).where(eq(area.projectId, projectId));
}
const ancestors = (rows: Row[], id: string | null): string[] => {
  const out: string[] = [];
  let cur = id ? rows.find((r) => r.id === id) : undefined;
  while (cur && out.length < 10) {
    out.push(cur.id);
    cur = cur.parentId ? rows.find((r) => r.id === cur!.parentId) : undefined;
  }
  return out;
};
const depthOf = (rows: Row[], id: string | null) => ancestors(rows, id).length;
const descendants = (rows: Row[], id: string): string[] => {
  const kids = rows.filter((r) => r.parentId === id).map((r) => r.id);
  return [...kids, ...kids.flatMap((k) => descendants(rows, k))];
};
/** Höhe des Teilbaums (1 = ohne Unterbereiche) */
const height = (rows: Row[], id: string): number => 1 + Math.max(0, ...rows.filter((r) => r.parentId === id).map((r) => height(rows, r.id)));

/** ADR 0210: privater Bereich in der Kette (private liegen nur oben, also höchstens einer) */
const privateOf = (rows: Row[], areaId: string | null): Row | undefined =>
  ancestors(rows, areaId).map((a) => rows.find((r) => r.id === a)!).find((r) => r.visibility === 'private');

/**
 * ADR 0210: Inhalte in einen privaten Bereich holen – nur, wenn dadurch niemand eine Aufgabe verliert, die ihr oder
 * ihm zugewiesen ist. `taskIds` = Aufgaben, die mitwandern. Andere Ziele: keine Prüfung.
 */
export async function assertPrivateTarget(q: Q, projectId: string, areaId: string | null, taskIds: string[]): Promise<void> {
  if (!areaId) return;
  const [a] = await q.select({ visibility: area.visibility, ownerId: area.ownerId }).from(area).where(and(eq(area.projectId, projectId), eq(area.id, areaId)));
  if (a?.visibility !== 'private' || !taskIds.length) return;
  const [other] = await q
    .select({ userId: schema.taskAssignee.userId })
    .from(schema.taskAssignee)
    .where(and(inArray(schema.taskAssignee.taskId, taskIds), sql`${schema.taskAssignee.userId} is distinct from ${a.ownerId}`))
    .limit(1);
  if (other) throw unprocessable('Aufgaben, die anderen zugewiesen sind, können nicht in deinen privaten Bereich – sonst würden sie für diese Personen verschwinden.', { areaId: ['anderen zugewiesen'] });
}

/** Projektleitung oder Leitung des Bereichs bzw. eines übergeordneten Bereichs */
async function canManage(q: Q, ctx: Ctx, rows: Row[], areaId: string | null): Promise<boolean> {
  // ADR 0210: einen privaten Bereich verwaltet nur, wem er gehört – auch nicht die Projektleitung
  const own = privateOf(rows, areaId);
  if (own) return own.ownerId === ctx.actor.id;
  if (ctx.role === 'lead') return true;
  if (!areaId) return false;
  const chain = ancestors(rows, areaId);
  if (!chain.length) return false;
  const [hit] = await q
    .select({ areaId: areaMember.areaId })
    .from(areaMember)
    .where(and(inArray(areaMember.areaId, chain), eq(areaMember.userId, ctx.actor.id), eq(areaMember.role, 'lead')));
  return !!hit;
}
const mustManage = async (q: Q, ctx: Ctx, rows: Row[], areaId: string | null) => {
  if (!(await canManage(q, ctx, rows, areaId))) throw forbidden(areaId ? 'Das darf die Projekt- oder Bereichsleitung.' : 'Das darf nur die Projektleitung.');
};

async function lock(tx: Tx, projectId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`areas/${projectId}`}))`);
}

function placeAmong(siblings: { id: string; position: string }[], selfId: string, beforeId?: string | null): string {
  const others = siblings.filter((x) => x.id !== selfId).sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
  const i = beforeId ? others.findIndex((x) => x.id === beforeId) : -1;
  try {
    if (i >= 0) return keyBetween(others[i - 1]?.position ?? null, others[i]!.position);
  } catch (err) {
    if (!(err instanceof PositionCollisionError)) throw err;
  }
  return keyBetween(others.at(-1)?.position ?? null, null);
}

/** Allgemein ist kein Inhaltsbereich, bekommt aber einen Platz zwischen den Hauptbereichen. */
async function orderedSiblings(tx: Tx, projectId: string, rows: Row[], parentId: string | null, includeDefault = false) {
  const siblings: { id: string; position: string }[] = rows.filter(r => r.parentId === parentId);
  if (parentId) return siblings;
  const [p] = await tx.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, projectId));
  let position = p?.settings.generalAreaPosition;
  if (!position && includeDefault) position = keyBetween([...siblings].sort((a, b) => a.position < b.position ? -1 : 1).at(-1)?.position ?? null, null);
  if (position) siblings.push({ id: 'allgemein', position });
  return siblings;
}

async function emitArea(tx: Tx, ctx: ProjectCtx, opId: string, dto: AreaDto, meta?: Record<string, unknown>) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'area.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: dto, meta: meta ?? null, area: dto.id });
}

/** Liegt der Bereich (oder ein übergeordneter) „nur fürs Team“ oder privat? Dann ändern Wechsel die Sichtbarkeit. */
const inTeamOnly = (rows: Row[], id: string) => ancestors(rows, id).some((a) => rows.find((r) => r.id === a)?.visibility !== 'project');

/* ---------- Bereiche ---------- */

/** Anlegen: oberste Ebene nur die Projektleitung, Unterbereiche auch die Bereichsleitung; wer anlegt, leitet ihn */
export async function createArea(ctx: Ctx, input: { opId: string; id?: string; name: string; parentId?: string | null; icon?: import('@werft/domain').SymbolId | null; color?: string | null; private?: boolean }) {
  const { opId, ...request } = input;
  return runOperation<AreaDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'area.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    await lock(tx, ctx.projectId);
    const rows = await all(tx, ctx.projectId);
    const parentId = input.parentId ?? null;
    if (parentId && (!rows.some((r) => r.id === parentId) || !ctxSeesStructure(ctx, parentId))) throw unprocessable('Diesen Bereich gibt es nicht mehr.', { parentId: ['unbekannt'] });
    if (input.private) {
      // ADR 0210: eigener privater Bereich – alle, die im Projekt bearbeiten dürfen; nur oben, höchstens einer
      if (ctx.role === 'guest' || ctx.access?.guest || stageOf(ctx.access) !== 'edit') throw forbidden('Einen privaten Bereich legen Projektmitglieder an, die bearbeiten dürfen.');
      if (parentId) throw unprocessable('Ein privater Bereich liegt immer auf der obersten Ebene.', { parentId: ['nur oberste Ebene'] });
      if (rows.some((r) => r.visibility === 'private' && r.ownerId === ctx.actor.id)) throw unprocessable('Du hast in diesem Projekt schon einen privaten Bereich.', { private: ['schon vorhanden'] });
    } else {
      if (privateOf(rows, parentId)) throw unprocessable('Private Bereiche haben keine Unterbereiche.', { parentId: ['privat'] });
      await mustManage(tx, ctx, rows, parentId);
    }
    if (depthOf(rows, parentId) + 1 > AREA_MAX_DEPTH) throw unprocessable(`Bereiche lassen sich höchstens ${AREA_MAX_DEPTH} Ebenen tief schachteln.`);
    if (input.id && (await tx.select({ id: area.id }).from(area).where(eq(area.id, input.id))).length) throw unprocessable('Diese ID ist schon vergeben.');
    const position = placeAmong(
      await orderedSiblings(tx, ctx.projectId, rows, parentId),
      '',
    );
    const [row] = await tx
      .insert(area)
      .values({
        ...(input.id ? { id: input.id } : {}),
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        parentId,
        name: input.name,
        color: input.color ?? null,
        icon: input.icon ?? null,
        position,
        createdBy: ctx.actor.id,
        ...(input.private ? { visibility: 'private' as const, ownerId: ctx.actor.id } : {}),
      })
      .returning();
    // Private Bereiche haben kein Team
    if (!input.private) await tx.insert(areaMember).values({ areaId: row!.id, projectId: ctx.projectId, userId: ctx.actor.id, role: 'lead' });
    const dto = await areaDto(tx, ctx.projectId, row!.id);
    // Ereignis mit Bereich: andere bekommen es nicht (Live, Verlauf)
    await emitArea(tx, ctx, opId, dto, { action: 'area-created', name: dto.name });
    return dto;
  });
}

async function lockArea(tx: Tx, projectId: string, id: string) {
  const [row] = await tx.select().from(area).where(and(eq(area.projectId, projectId), eq(area.id, id))).for('update');
  if (!row) throw notFound('Diesen Bereich gibt es nicht mehr.');
  return row;
}

export async function updateArea(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number; patch: { name?: string; icon?: import('@werft/domain').SymbolId | null; color?: string | null; visibility?: 'project' | 'team' } }) {
  const { opId, ...request } = input;
  return runOperation<AreaDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'area.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lockArea(tx, ctx.projectId, id);
    await mustManage(tx, ctx, await all(tx, ctx.projectId), id);
    if (row.version !== input.expectedVersion) throw versionConflict(await areaDto(tx, ctx.projectId, id));
    // ADR 0210: privat bleibt privat – veröffentlichen geht über „Auflösen“ oder Verschieben einzelner Inhalte
    if (input.patch.visibility && row.visibility === 'private') throw unprocessable('Ein privater Bereich lässt sich nicht umschalten.', { visibility: ['privat'] });
    const visibility = input.patch.visibility ?? row.visibility;
    await tx
      .update(area)
      .set({ icon: input.patch.icon === undefined ? row.icon : input.patch.icon, name: input.patch.name ?? row.name, color: input.patch.color === undefined ? row.color : input.patch.color, visibility, version: row.version + 1 })
      .where(eq(area.id, id));
    const dto = await areaDto(tx, ctx.projectId, id);
    const changed = visibility !== row.visibility;
    await emitArea(tx, ctx, opId, dto, changed ? { action: visibility === 'team' ? 'area-team-only' : 'area-project-wide', name: dto.name } : undefined);
    if (changed) await emitAccessChanged(tx, ctx, opId);
    return dto;
  });
}

/** Verschieben (andere Ober-Ebene oder Reihenfolge); nie unter sich selbst, höchstens drei Ebenen */
export async function moveArea(ctx: Ctx, id: string, input: { opId: string; expectedVersion: number; parentId: string | null; beforeId?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<AreaDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'area.move', request: { id, ...request } }, 200, async (tx) => {
    await lock(tx, ctx.projectId);
    const row = await lockArea(tx, ctx.projectId, id);
    const rows = await all(tx, ctx.projectId);
    if (row.version !== input.expectedVersion) throw versionConflict(await areaDto(tx, ctx.projectId, id));
    const target = input.parentId;
    if (target && (!rows.some((r) => r.id === target) || !ctxSeesStructure(ctx, target))) throw unprocessable('Diesen Bereich gibt es nicht mehr.');
    if (target && (target === id || descendants(rows, id).includes(target))) throw unprocessable('Ein Bereich kann nicht unter sich selbst liegen.');
    // ADR 0210: private Bereiche bleiben oben und nehmen keine Unterbereiche auf
    if (target && row.visibility === 'private') throw unprocessable('Ein privater Bereich liegt immer auf der obersten Ebene.');
    if (target && privateOf(rows, target)) throw unprocessable('Private Bereiche haben keine Unterbereiche.');
    await mustManage(tx, ctx, rows, row.parentId ?? id);
    if (target !== row.parentId) await mustManage(tx, ctx, rows, target);
    if (depthOf(rows, target) + height(rows, id) > AREA_MAX_DEPTH) throw unprocessable(`Bereiche lassen sich höchstens ${AREA_MAX_DEPTH} Ebenen tief schachteln.`);
    if (input.beforeId === 'allgemein' && target) throw unprocessable('Allgemein gehört zur obersten Ebene.');
    if (input.beforeId && input.beforeId !== 'allgemein' && !rows.some(r => r.id === input.beforeId && r.parentId === target && ctxSeesStructure(ctx, r.id))) throw unprocessable('Diesen Nachbarbereich gibt es nicht mehr.');
    const position = placeAmong(
      await orderedSiblings(tx, ctx.projectId, rows, target, input.beforeId === 'allgemein'),
      id,
      input.beforeId,
    );
    await tx.update(area).set({ parentId: target, position, version: row.version + 1 }).where(eq(area.id, id));
    const dto = await areaDto(tx, ctx.projectId, id);
    await emitArea(tx, ctx, opId, dto);
    if (target !== row.parentId && (inTeamOnly(rows, id) || (target && inTeamOnly(rows, target)))) await emitAccessChanged(tx, ctx, opId);
    return dto;
  });
}

/**
 * Auflösen: Inhalte (Listen, Ordner, Seiten, Themen) und Unterbereiche wandern in den übergeordneten Bereich bzw.
 * nach „Allgemein“. `reassign` erledigt das je Modul in derselben Transaktion; ein Ereignis für alle (Clients laden neu).
 */
export async function dissolveArea(ctx: Ctx, id: string, opId: string, reassign: (tx: Tx, from: string, to: string | null) => Promise<void>) {
  return runOperation<{ id: string; parentId: string | null }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'area.dissolve', request: { id } }, 200, async (tx) => {
    await lock(tx, ctx.projectId);
    const row = await lockArea(tx, ctx.projectId, id);
    const rows = await all(tx, ctx.projectId);
    await mustManage(tx, ctx, rows, row.parentId ?? id);
    await reassign(tx, id, row.parentId);
    const kids = rows.filter((r) => r.parentId === id).sort((a, b) => (a.position < b.position ? -1 : 1));
    // Unterbereiche an die Stelle des aufgelösten Bereichs (Reihenfolge bleibt)
    let after = row.position;
    const siblings = await orderedSiblings(tx, ctx.projectId, rows, row.parentId);
    const next = siblings.filter((r) => r.position > row.position).sort((a, b) => (a.position < b.position ? -1 : 1))[0]?.position ?? null;
    for (const k of kids) {
      let pos: string;
      try {
        pos = keyBetween(after, next);
      } catch {
        pos = keyBetween(after, null);
      }
      await tx.update(area).set({ parentId: row.parentId, position: pos, version: sql`${area.version} + 1` }).where(eq(area.id, k.id));
      after = pos;
    }
    await tx.delete(area).where(eq(area.id, id));
    // Inhalte und Unterbereiche wandern nach oben – dort sehen sie ggf. andere Personen
    if (inTeamOnly(rows, id)) await emitAccessChanged(tx, ctx, opId);
    await emitEvent(tx, {
      scope: scopeOf(ctx.projectId),
      workspaceId: ctx.workspaceId,
      type: 'area.removed',
      actorId: ctx.actor.id,
      opId,
      entityId: id,
      payload: { id, parentId: row.parentId },
      // ADR 0210: der Name eines privaten Bereichs gehört nicht in den gemeinsamen Verlauf
      meta: row.visibility === 'private' ? null : { action: 'area-dissolved', name: row.name },
    });
    return { id, parentId: row.parentId };
  });
}

/* ---------- Team ---------- */

/** Aufnehmen oder Rolle ändern (nur Projektmitglieder) */
export async function setMember(ctx: Ctx, id: string, userId: string, input: { opId: string; role: AreaRole }) {
  const { opId, ...request } = input;
  return runOperation<AreaDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'area.member.set', request: { id, userId, ...request } }, 200, async (tx) => {
    const own = await lockArea(tx, ctx.projectId, id);
    const rows = await all(tx, ctx.projectId);
    await mustManage(tx, ctx, rows, id);
    if (own.visibility === 'private') throw unprocessable('Ein privater Bereich hat kein Team.', { userId: ['privat'] });
    const [pm] = await tx.select({ userId: projectMember.userId, role: projectMember.role }).from(projectMember).where(and(eq(projectMember.projectId, ctx.projectId), eq(projectMember.userId, userId)));
    if (!pm) throw unprocessable('Diese Person ist nicht im Projekt.', { userId: ['kein Projektmitglied'] });
    // Gäste (P15) sind in keinem Team – ihre Sicht regelt die Freigabe
    if (pm.role === 'guest') throw unprocessable('Gäste können nicht ins Team aufgenommen werden.', { userId: ['Gast'] });
    await tx
      .insert(areaMember)
      .values({ areaId: id, projectId: ctx.projectId, userId, role: input.role })
      .onConflictDoUpdate({ target: [areaMember.areaId, areaMember.userId], set: { role: input.role } });
    await tx.update(area).set({ version: sql`${area.version} + 1` }).where(eq(area.id, id));
    const dto = await areaDto(tx, ctx.projectId, id);
    await emitArea(tx, ctx, opId, dto);
    if (inTeamOnly(rows, id)) await emitAccessChanged(tx, ctx, opId);
    return dto;
  });
}

/** Aus dem Team nehmen (Leitung) oder selbst austreten */
export async function removeMember(ctx: Ctx, id: string, userId: string, opId: string) {
  return runOperation<AreaDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'area.member.remove', request: { id, userId } }, 200, async (tx) => {
    await lockArea(tx, ctx.projectId, id);
    const rows = await all(tx, ctx.projectId);
    if (userId !== ctx.actor.id) await mustManage(tx, ctx, rows, id);
    await tx.delete(areaMember).where(and(eq(areaMember.areaId, id), eq(areaMember.userId, userId)));
    await tx.update(area).set({ version: sql`${area.version} + 1` }).where(eq(area.id, id));
    const dto = await areaDto(tx, ctx.projectId, id);
    await emitArea(tx, ctx, opId, dto);
    if (inTeamOnly(rows, id)) await emitAccessChanged(tx, ctx, opId);
    return dto;
  });
}

