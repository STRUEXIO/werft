import { and, eq, sql as dsql } from 'drizzle-orm';
import type { CreateFieldInput, CustomFieldDto, UpdateFieldInput } from '@werft/contracts';
import { FIELDS_MAX, keyBetween, PositionCollisionError } from '@werft/domain';
import { notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import type { ProjectCtx } from '../tasks/service.js';
import * as repo from './repository.js';
import { getList } from '../tasks/repository.js';
import { ctxSeesStructure } from '../access/service.js';
import { dropUnfitPersonValues, renameFieldRoles, requirePeopleTool } from './contacts.js';
import { requireEventsTool } from './events.js';
import { allowsContacts } from '@werft/domain';

async function validateLists(tx: Tx, ctx: ProjectCtx, ids?: string[] | null) {
  for (const id of new Set(ids ?? [])) {
    const list = await getList(tx, ctx.projectId, id);
    if (!list || !ctxSeesStructure(ctx, list.areaId)) throw notFound('Diese Liste gibt es nicht.');
  }
}


const { customField, task } = schema;
const overlaps = (a?: string[] | null, b?: string[] | null) => !a || !b || a.some(id => b.includes(id));
const scopeOf = (projectId: string) => ({ type: 'project' as const, id: projectId });

async function emitField(tx: Tx, ctx: ProjectCtx, opId: string, dto: CustomFieldDto) {
  await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'access.changed', actorId: ctx.actor.id, opId, entityId: dto.id, payload: {} });
}

async function lock(tx: Tx, ctx: ProjectCtx, id: string) {
  const [row] = await tx.select().from(customField).where(and(eq(customField.projectId, ctx.projectId), eq(customField.id, id))).for('update');
  if (!row) throw notFound('Dieses Feld gibt es nicht mehr.');
  return row;
}

/** Wert aus allen Aufgaben entfernen (ohne Versionssprung – wie beim Löschen eines Labels) */
async function clearValues(tx: Tx, projectId: string, fieldId: string, onlyValues?: string[]) {
  await tx
    .update(task)
    .set({ fields: dsql`${task.fields} - ${fieldId}::text` })
    .where(
      and(
        eq(task.projectId, projectId),
        dsql`${task.fields} ? ${fieldId}::text`,
        onlyValues ? dsql`${task.fields}->>${fieldId}::text = any(string_to_array(${onlyValues.join(',')}, ','))` : undefined,
      ),
    );
}

/** Feld anlegen (P18): ans Ende; höchstens FIELDS_MAX je Projekt */
export async function create(ctx: ProjectCtx, input: CreateFieldInput) {
  const { opId, ...request } = input;
  return runOperation<CustomFieldDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'field.create', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    await validateLists(tx, ctx, input.listIds);
    // ADR 0238: Personenfelder mit Kontakten brauchen das Werkzeug Personen
    if (input.source && input.kind !== 'person') throw unprocessable('Eine Quelle gibt es nur bei Personenfeldern.');
    if (input.kind === 'person' && allowsContacts(input.source)) await requirePeopleTool(tx, ctx.projectId);
    // ADR 0239: Mehrfachauswahl nur bei Personen; Terminfelder brauchen das Werkzeug Termine
    if (input.multiple && input.kind !== 'person') throw unprocessable('Mehrere Werte gibt es nur bei Personenfeldern.');
    if (input.kind === 'event') await requireEventsTool(tx, ctx.projectId);
    const all = await repo.fields(tx, ctx.projectId);
    if (all.length >= FIELDS_MAX) throw unprocessable(`Ein Projekt hat höchstens ${FIELDS_MAX} eigene Felder.`);
    if (all.some((f) => f.name.toLowerCase() === input.name.toLowerCase() && overlaps(f.listIds, input.listIds))) throw unprocessable('Ein Feld mit diesem Namen gibt es schon.', { name: ['doppelt'] });
    const [row] = await tx
      .insert(customField)
      .values({
        ...(input.id ? { id: input.id } : {}),
        workspaceId: ctx.workspaceId,
        projectId: ctx.projectId,
        name: input.name,
        listIds: input.listIds ?? null,
        kind: input.kind,
        options: input.kind === 'select' ? input.options : [],
        source: input.kind === 'person' && input.source && input.source !== 'members' ? input.source : null,
        multiple: input.kind === 'person' && !!input.multiple,
        showOnCard: !!input.showOnCard,
        position: keyBetween(all.at(-1)?.position ?? null, null),
      })
      .returning();
    const dto = repo.toFieldDto(row!);
    await emitField(tx, ctx, opId, dto);
    return dto;
  });
}

/** Umbenennen, Auswahlwerte pflegen (entfernte verschwinden aus den Aufgaben), umsortieren */
export async function update(ctx: ProjectCtx, id: string, input: UpdateFieldInput) {
  const { opId, ...request } = input;
  return runOperation<CustomFieldDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'field.update', request: { id, ...request } }, 200, async (tx) => {
    const row = await lock(tx, ctx, id);
    if (row.version !== input.expectedVersion) throw versionConflict(repo.toFieldDto(row));
    const p = input.patch;
    await validateLists(tx, ctx, p.listIds);
    const others = (await repo.fields(tx, ctx.projectId)).filter((f) => f.id !== id);
    if (others.some((f) => f.name.toLowerCase() === (p.name ?? row.name).toLowerCase() && overlaps(f.listIds, p.listIds === undefined ? row.listIds : p.listIds))) throw unprocessable('Ein Feld mit diesem Namen gibt es schon.', { name: ['doppelt'] });
    if (p.options && row.kind !== 'select') throw unprocessable('Nur Auswahlfelder haben Auswahlwerte.');
    // ADR 0238: Quelle eines Personenfelds ändern – Werte, die nicht mehr passen, werden leer
    const source = p.source === undefined ? row.source : p.source === 'members' ? null : p.source;
    // ADR 0239: Mehrfachauswahl – beim Zurückschalten bleibt je Aufgabe die erste Person
    const multiple = p.multiple ?? row.multiple;
    if (p.multiple !== undefined && row.kind !== 'person') throw unprocessable('Mehrere Werte gibt es nur bei Personenfeldern.');
    if (p.source !== undefined && row.kind !== 'person') throw unprocessable('Eine Quelle gibt es nur bei Personenfeldern.');
    if (p.source !== undefined || p.multiple !== undefined) {
      if (allowsContacts(source)) await requirePeopleTool(tx, ctx.projectId);
      await dropUnfitPersonValues(tx, ctx.projectId, id, source, multiple);
    }
    let position = row.position;
    if (p.afterId !== undefined) {
      const after = p.afterId ? others.find((f) => f.id === p.afterId) : null;
      if (p.afterId && !after) throw unprocessable('Dieses Feld gibt es nicht.');
      const next = after ? others[others.indexOf(after) + 1] : others[0];
      try {
        position = keyBetween(after?.position ?? null, next?.position ?? null);
      } catch (err) {
        if (!(err instanceof PositionCollisionError)) throw err;
        position = keyBetween(others.at(-1)?.position ?? null, null);
      }
    }
    if (p.options) {
      const keep = new Set(p.options.map((o) => o.id));
      const gone = row.options.filter((o) => !keep.has(o.id)).map((o) => o.id);
      if (gone.length) await clearValues(tx, ctx.projectId, id, gone);
    }
    const [u] = await tx
      .update(customField)
      .set({ listIds: p.listIds === undefined ? row.listIds : p.listIds, name: p.name ?? row.name, options: p.options ?? row.options, source, multiple, showOnCard: p.showOnCard ?? row.showOnCard, position, version: row.version + 1 })
      .where(eq(customField.id, id))
      .returning();
    // ADR 0238: Rollen eines Kontaktfelds heißen wie das Feld
    if (row.kind === 'person' && p.name && p.name !== row.name) await renameFieldRoles(tx, ctx.projectId, id, p.name);
    const dto = repo.toFieldDto(u!);
    await emitField(tx, ctx, opId, dto);
    return dto;
  });
}

/** Feld löschen: Werte verschwinden aus allen Aufgaben, die Aufgaben bleiben */
export async function remove(ctx: ProjectCtx, id: string, opId: string) {
  return runOperation<{ removed: true }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'field.remove', request: { id } }, 200, async (tx) => {
    await lock(tx, ctx, id);
    await clearValues(tx, ctx.projectId, id);
    await tx.delete(customField).where(eq(customField.id, id));
    await emitEvent(tx, { scope: scopeOf(ctx.projectId), workspaceId: ctx.workspaceId, type: 'field.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id } });
    return { removed: true as const };
  });
}
