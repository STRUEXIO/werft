import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { FORM_UPLOAD_MAX_BYTES, FORM_UPLOAD_PER_FIELD, FORM_UPLOAD_TYPES, type FormField, type FormUploadDto } from '@werft/contracts';
import { unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import * as files from '../../platform/files.js';

/**
 * Uploads in öffentlichen Formularen (W2, ADR 0073). Kein Virenscanner in Werft – die Strategie ist daher eng:
 * Liste erlaubter Arten, Prüfung des Dateianfangs passend zur Endung, Größenbegrenzung, je Einreichung höchstens
 * wenige Dateien, Download immer als Anhang (`nosniff`) und nie eingebettet. Nicht abgeschickte Dateien verfallen.
 */
const { intakeUpload } = schema;
const MAX_PER_SUBMISSION = 10;

const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ZIP = [0x50, 0x4b, 0x03, 0x04];
/** Dateianfang passt zur Endung? (Office/ODF sind ZIP-Container; Text muss gültiges UTF-8 ohne NUL sein) */
export function sniff(ext: string, b: Uint8Array): boolean {
  switch (ext) {
    case 'pdf':
      return starts(b, [0x25, 0x50, 0x44, 0x46]);
    case 'png':
      return starts(b, [0x89, 0x50, 0x4e, 0x47]);
    case 'jpg':
    case 'jpeg':
      return starts(b, [0xff, 0xd8, 0xff]);
    case 'gif':
      return starts(b, [0x47, 0x49, 0x46, 0x38]);
    case 'webp':
      return starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8);
    case 'docx':
    case 'xlsx':
    case 'pptx':
    case 'odt':
    case 'ods':
    case 'odp':
      return starts(b, ZIP);
    case 'txt':
    case 'csv':
      if (b.includes(0)) return false;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(b);
        return true;
      } catch {
        return false;
      }
    default:
      return false;
  }
}
const MIME: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain', csv: 'text/csv', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation' };

export function cleanName(raw: string): string {
  const base = raw.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(-120);
  return base || 'datei';
}

/** Eine Datei zu einer offenen Einreichung annehmen (nur Formulare mit Datei-Feld) */
export async function accept(form: { id: string; projectId: string; fields: FormField[] }, workspaceId: string, submissionId: string, rawName: string, data: Uint8Array): Promise<FormUploadDto> {
  if (!form.fields.some((f) => f.kind === 'file')) throw unprocessable('Dieses Formular nimmt keine Dateien an.');
  const name = cleanName(rawName);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!(FORM_UPLOAD_TYPES as readonly string[]).includes(ext)) throw unprocessable(`Diese Dateiart ist nicht erlaubt. Möglich: ${FORM_UPLOAD_TYPES.join(', ')}.`);
  if (!data.byteLength) throw unprocessable('Die Datei ist leer.');
  if (data.byteLength > FORM_UPLOAD_MAX_BYTES) throw unprocessable(`Die Datei ist größer als ${FORM_UPLOAD_MAX_BYTES / 1024 / 1024} MB.`);
  if (!sniff(ext, data.subarray(0, 64 * 1024))) throw unprocessable('Der Inhalt passt nicht zur Dateiendung.');
  const existing = await db.select({ id: intakeUpload.id }).from(intakeUpload).where(and(eq(intakeUpload.formId, form.id), eq(intakeUpload.submissionId, submissionId)));
  if (existing.length >= MAX_PER_SUBMISSION) throw unprocessable('Zu viele Dateien für eine Einreichung.');
  const id = randomUUID();
  const key = `${form.projectId}/${id}`;
  const r = await files.storeBuffer(data, key);
  await db.insert(intakeUpload).values({ id, workspaceId, projectId: form.projectId, formId: form.id, submissionId, name, mime: MIME[ext]!, size: r.size, sha256: r.sha256, storageKey: key });
  return { id, name, size: r.size };
}

/** Beim Absenden: Feldwert (IDs, kommagetrennt) prüfen – nur Uploads dieser Einreichung, noch nicht verwendet */
export async function resolve(tx: Tx, formId: string, submissionId: string, value: string) {
  const ids = [...new Set(value.split(',').map((x) => x.trim()).filter(Boolean))];
  if (ids.length > FORM_UPLOAD_PER_FIELD) return { error: `Höchstens ${FORM_UPLOAD_PER_FIELD} Dateien.` } as const;
  if (!ids.length) return { rows: [] as (typeof schema.intakeUpload.$inferSelect)[] };
  if (!ids.every((x) => /^[0-9a-f-]{36}$/.test(x))) return { error: 'Bitte die Dateien erneut hochladen.' } as const;
  const rows = await tx.select().from(intakeUpload).where(and(inArray(intakeUpload.id, ids), eq(intakeUpload.formId, formId), eq(intakeUpload.submissionId, submissionId), isNull(intakeUpload.usedAt)));
  if (rows.length !== ids.length) return { error: 'Bitte die Dateien erneut hochladen.' } as const;
  return { rows };
}

export async function markUsed(tx: Tx, ids: string[]) {
  if (ids.length) await tx.update(intakeUpload).set({ usedAt: new Date() }).where(inArray(intakeUpload.id, ids));
}

/** ADR 0252: Datei eines nicht verwendeten Uploads entfernen (Formular gelöscht) */
export const removeFile = (key: string) => files.remove(key);

/** Aufräumen: nicht abgeschickte Uploads nach 24 h samt Datei entfernen */
export async function purgeUploads(hours = 24): Promise<number> {
  const old = await db.select({ id: intakeUpload.id, key: intakeUpload.storageKey }).from(intakeUpload).where(and(isNull(intakeUpload.usedAt), lt(intakeUpload.createdAt, new Date(Date.now() - hours * 3_600_000))));
  for (const u of old) await files.remove(u.key).catch(() => {});
  if (old.length) await db.delete(intakeUpload).where(inArray(intakeUpload.id, old.map((u) => u.id)));
  return old.length;
}
