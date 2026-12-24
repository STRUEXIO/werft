import type { FilePreviewDto } from '@werft/contracts';
import { AppError, notFound } from '../../app/errors.js';
import * as storage from '../../platform/files.js';
import { converter, maxBytes, officeExt, sheetNames, toPdf } from '../../platform/office.js';
import { getForDownload } from './service.js';

type State = Omit<FilePreviewDto, 'versionId'>;
type Entry = { state: State; pdf?: Uint8Array; expires: number };
// Nur abgeleitete Daten: keine neuen Dateien/Versionen in der Ablage. Begrenzter, flüchtiger Cache.
const cache = new Map<string, Entry>();
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 8;
let tail = Promise.resolve();
const empty = (state: State['state']): State => ({ state, reason: null, pages: null, sheets: null });
function prune() {
  for (const [key, entry] of cache) if (entry.state.state !== 'pending' && entry.expires < Date.now()) cache.delete(key);
}
function room(bytes: number, keep?: string) {
  prune();
  const used = () => [...cache.values()].reduce((n, e) => n + (e.pdf?.byteLength ?? 0), 0);
  for (const [key, e] of cache) {
    if (used() + bytes <= MAX_BYTES && (keep || cache.size < MAX_ENTRIES)) break;
    if (key !== keep && e.state.state !== 'pending') cache.delete(key);
  }
}

/** Jeder Abruf wird vor Cachezugriff erneut gegen die sichtbare Aufgabe geprüft (Route + getForDownload). */
type PreviewRow = { name: string; size: number; storageKey: string };
async function entryOf(row: PreviewRow) {
  const ext = officeExt(row.name);
  if (!ext) return { row, entry: { state: empty('none'), expires: 0 } as Entry };
  prune();
  let entry = cache.get(row.storageKey);
  if (!entry) {
    room(0);
    if (cache.size >= MAX_ENTRIES) throw new AppError(429, 'rate_limited', 'Die Vorschau ist ausgelastet. Bitte versuche es gleich noch einmal.');
    entry = { state: empty('pending'), expires: 0 };
    cache.set(row.storageKey, entry);
    const current = entry;
    // Höchstens eine Anhang-Umwandlung gleichzeitig; Dateibytes erst im laufenden Auftrag lesen.
    tail = tail.then(async () => {
      const fail = (reason: State['reason']) => { current.state = { ...empty('failed'), reason }; };
      try {
        if (row.size > maxBytes()) return fail('too_large');
        if (!converter()) return fail('unavailable');
        const { stream } = await storage.open(row.storageKey);
        const data = new Uint8Array(await new Response(stream).arrayBuffer());
        const result = await toPdf(data, ext);
        if (!result.ok) return fail(result.reason);
        if (result.pdf.byteLength > MAX_BYTES) return fail('too_large');
        room(result.pdf.byteLength, row.storageKey);
        current.pdf = result.pdf;
        current.state = { ...empty('ready'), pages: result.pages, sheets: sheetNames(data, ext) };
      } catch { fail('damaged'); }
      finally { current.expires = Date.now() + (current.state.state === 'failed' ? 60_000 : 5 * 60_000); }
    });
  }
  return { row, entry };
}

export async function previewOf(projectId: string, id: string): Promise<State> {
  const row = await getForDownload(projectId, id); if (!row) throw notFound();
  return previewForRow(row);
}
export async function pdfOf(projectId: string, id: string) {
  const row = await getForDownload(projectId, id); if (!row) throw notFound();
  return pdfForRow(row);
}
/** Nur mit einer zuvor rechtegeprüften Zeile aufrufen. */
export async function previewForRow(row: PreviewRow): Promise<State> { return (await entryOf(row)).entry.state; }
export async function pdfForRow(row: PreviewRow) {
  const { entry } = await entryOf(row);
  if (!entry.pdf) throw notFound('Die Vorschau ist noch nicht verfügbar.');
  return { pdf: entry.pdf, name: row.name.replace(/\.[^.]+$/, '') + '.pdf' };
}
/** Tests warten auf abgeschlossene Umwandlungen, bevor sie Originale/Datenbank entfernen. */
export const idle = () => tail;
