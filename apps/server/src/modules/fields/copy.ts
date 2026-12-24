import { idsOf, type FV } from './contacts.js';
import { visibleFields } from './repository.js';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import type { CopyRun } from '../templates/types.js';

/** Eigene Felder (P18) gehören zur Struktur und kommen immer mit; Auswahlwerte behalten ihre IDs */
export async function copyFields(run: CopyRun) {
  const visible = new Set((await visibleFields(run.tx, run.from, new Set(run.maps.list.keys()), run.access)).map(f => f.id));
  const rows = (await run.tx.select().from(schema.customField).where(eq(schema.customField.projectId, run.from))).filter(f => visible.has(f.id));
  for (const r of rows) run.maps.field.set(r.id, { id: randomUUID(), kind: r.kind });
  if (!rows.length) return;
  await run.tx.insert(schema.customField).values(
    rows.map((r) => ({ id: run.maps.field.get(r.id)!.id, workspaceId: run.workspaceId, projectId: run.to, name: r.name, listIds: r.listIds ? r.listIds.flatMap(id => run.maps.list.has(id) ? [run.maps.list.get(id)!] : []) : null, kind: r.kind, options: r.options, position: r.position, multiple: r.multiple, showOnCard: r.showOnCard })),
  );
}

/** Werte einer Aufgabe auf die neuen Felder umschreiben; Personen nur, wenn sie mitkommen */
export function mapFieldValues(run: CopyRun, values: Record<string, FV> | null): Record<string, FV> {
  const out: Record<string, FV> = {};
  for (const [id, v] of Object.entries(values ?? {})) {
    const f = run.maps.field.get(id);
    if (!f) continue;
    // ADR 0238/0239: nur Mitglieder, die mitkommen – Personen ohne Konto (Personendaten) nie
    if (f.kind === 'person') {
      const keep = idsOf(v).filter((x) => run.members.has(x));
      if (!keep.length) continue;
      out[f.id] = Array.isArray(v) ? keep : keep[0]!;
      continue;
    }
    // ADR 0239: Termine werden erst nach den Aufgaben kopiert – vorläufig die alte ID, `remapEventFields` hängt um
    if (f.kind === 'event') {
      if (typeof v === 'string') out[f.id] = v;
      continue;
    }
    out[f.id] = v;
  }
  return out;
}

/** ADR 0239: Terminfelder der kopierten Aufgaben auf die kopierten Termine umhängen; was nicht mitkam, wird geleert */
export async function remapEventFields(run: CopyRun) {
  const ids = [...run.maps.field.values()].filter((f) => f.kind === 'event').map((f) => f.id);
  if (!ids.length) return;
  const rows = await run.tx.select({ id: schema.task.id, fields: schema.task.fields }).from(schema.task).where(eq(schema.task.projectId, run.to));
  for (const r of rows) {
    if (!ids.some((id) => r.fields && id in r.fields)) continue;
    const next = { ...r.fields };
    for (const id of ids) {
      const v = next[id];
      if (v === undefined) continue;
      const e = typeof v === 'string' ? run.maps.event.get(v) : undefined;
      if (e) next[id] = e;
      else delete next[id];
    }
    await run.tx.update(schema.task).set({ fields: next }).where(eq(schema.task.id, r.id));
  }
}
