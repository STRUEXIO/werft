/*
 * ADR 0336: material for “Plan with AI” – files the person attaches (task lists as Excel/CSV, last year's
 * documents). Each file is read once on upload: tables as rows (every sheet), everything else as text (PDF,
 * Word, ODF, plain text). Only the extracted text is kept, as an `ai_result` of kind `material`, for one day
 * and only for the uploader; the file itself stays in the browser and – if wanted – is put into the new
 * project's files afterwards.
 */
import { and, eq, gt, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { AiPlanMaterialDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { badRequest, forbidden, notFound, unprocessable } from '../../app/errors.js';
import { db, schema as s } from '../../platform/db/index.js';
import { toText } from '../../platform/office.js';
import { hit } from '../../platform/ratelimit.js';
import { readCsv, readXlsx, type Sheet } from '../../platform/xlsxRead.js';
import { policyAllows, policyMessage } from '../policies/rules.js';
import { aiConn } from './client.js';

export const MATERIAL_MAX_BYTES = 15 * 1024 * 1024;
export const MATERIAL_MAX_FILES = 6;
/** Characters kept per file and sent in total */
const PER_FILE = 30_000;
export const MATERIAL_BUDGET = 48_000;
const DAY = 86_400_000;

type Material = { name: string; kind: 'table' | 'text'; text: string; sheets: number; rows: number; truncated: boolean };

/** Rows as a compact table: tab-separated, empty trailing columns dropped, long cells cut */
function tableText(sheets: Sheet[]): { text: string; rows: number; truncated: boolean } {
  const parts: string[] = [];
  let rows = 0;
  let size = 0;
  let truncated = false;
  for (const sh of sheets) {
    if (!sh.rows.length) continue;
    const width = Math.max(...sh.rows.map((r) => r.reduce((w, c, i) => (c ? i + 1 : w), 0)));
    const lines = [`## ${sheets.length > 1 ? `Tabellenblatt „${sh.name}“` : sh.name || 'Tabelle'}`];
    for (const r of sh.rows) {
      const line = r.slice(0, width).map((c) => (c.length > 160 ? `${c.slice(0, 157)}…` : c)).join('\t');
      if (size + line.length > PER_FILE) {
        truncated = true;
        break;
      }
      lines.push(line);
      size += line.length + 1;
      rows++;
    }
    parts.push(lines.join('\n'));
    if (truncated) break;
  }
  return { text: parts.join('\n\n'), rows, truncated };
}

export async function readMaterial(name: string, data: Uint8Array): Promise<Material> {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'xls') throw unprocessable('Alte Excel-Dateien (.xls) bitte als .xlsx oder .csv speichern.');
  if (ext === 'xlsx' || ext === 'xlsm') {
    let sheets: Sheet[];
    try {
      sheets = readXlsx(data);
    } catch {
      throw unprocessable('Die Excel-Datei ließ sich nicht lesen.');
    }
    const t = tableText(sheets);
    if (!t.rows) throw unprocessable('In der Excel-Datei steht nichts.');
    return { name, kind: 'table', text: t.text, sheets: sheets.filter((x) => x.rows.length).length, rows: t.rows, truncated: t.truncated };
  }
  if (ext === 'csv' || ext === 'tsv') {
    const t = tableText([{ name: 'Tabelle', rows: readCsv(Buffer.from(data).toString('utf8')) }]);
    if (!t.rows) throw unprocessable('In der Datei steht nichts.');
    return { name, kind: 'table', text: t.text, sheets: 1, rows: t.rows, truncated: t.truncated };
  }
  const r = await toText(data, name, PER_FILE);
  if (!r.ok) {
    const why: Record<string, string> = {
      unsupported: 'Diese Dateiart kann Werft nicht lesen (möglich: Excel, CSV, Word, PDF, OpenDocument, Text).',
      empty: 'In der Datei steht kein lesbarer Text.',
      encrypted: 'Die Datei ist verschlüsselt.',
      too_large: 'Die Datei ist zu groß.',
      unavailable: 'Office-Dateien kann dieser Server gerade nicht lesen.',
    };
    throw unprocessable(why[r.reason] ?? 'Die Datei ließ sich nicht lesen.');
  }
  return { name, kind: 'text', text: r.text, sheets: 0, rows: 0, truncated: r.truncated };
}

export async function addMaterial(actor: SessionUser, workspaceId: string, name: string, data: Uint8Array): Promise<AiPlanMaterialDto> {
  if (!aiConn('planning')) throw notFound();
  if (!(await policyAllows(workspaceId, 'ai'))) throw forbidden(policyMessage('ai'));
  await hit(`ai-material:${actor.id}`, 30, 10 * 60_000);
  if (!name || name.length > 255) throw badRequest('Dateiname fehlt.');
  if (!data.byteLength) throw badRequest('Die Datei ist leer.');
  if (data.byteLength > MATERIAL_MAX_BYTES) throw unprocessable('Die Datei ist zu groß (höchstens 15 MB).');
  const m = await readMaterial(name, data);
  const id = randomUUID();
  await db.insert(s.aiResult).values({ id, workspaceId, projectId: null, kind: 'material', createdBy: actor.id, data: m });
  return { id, name: m.name, kind: m.kind, sheets: m.sheets, rows: m.rows, chars: m.text.length, truncated: m.truncated };
}

/** The person's own material from the last day, in the given order, shortened to one budget */
export async function materialFor(actor: SessionUser, workspaceId: string, ids: string[]): Promise<Material[]> {
  if (!ids.length) return [];
  const rows = await db
    .select()
    .from(s.aiResult)
    .where(and(inArray(s.aiResult.id, ids), eq(s.aiResult.kind, 'material'), eq(s.aiResult.workspaceId, workspaceId), eq(s.aiResult.createdBy, actor.id), gt(s.aiResult.createdAt, new Date(Date.now() - DAY))));
  if (rows.length !== new Set(ids).size) throw unprocessable('Angehängte Dateien sind abgelaufen – bitte noch einmal anhängen.');
  const list = ids.map((id) => rows.find((r) => r.id === id)!.data as unknown as Material);
  // fair share: small files keep everything, the rest is split among the larger ones
  let left = MATERIAL_BUDGET;
  const sorted = [...list].sort((a, b) => a.text.length - b.text.length);
  const keep = new Map<Material, number>();
  sorted.forEach((m, i) => {
    const share = Math.floor(left / (sorted.length - i));
    const n = Math.min(m.text.length, share);
    keep.set(m, n);
    left -= n;
  });
  return list.map((m) => (keep.get(m)! < m.text.length ? { ...m, text: `${m.text.slice(0, keep.get(m)!)}\n[… gekürzt]`, truncated: true } : m));
}

export function materialBlock(list: Material[], de: boolean): string {
  if (!list.length) return '';
  return list
    .map((m) => `=== ${de ? 'Anhang' : 'Attachment'}: ${m.name} (${m.kind === 'table' ? (de ? 'Tabelle, Spalten durch Tabulator getrennt' : 'table, tab-separated') : de ? 'Text' : 'text'}) ===\n${m.text}`)
    .join('\n\n');
}
