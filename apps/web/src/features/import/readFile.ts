import { parseCsvImport, parseTableImport, toTaskPlan, type ParsedTaskImport } from '@werft/domain';
import { readXlsx, XlsxError } from './xlsx.js';

/** A spreadsheet with recognized tasks (Excel can have several) */
export interface SheetChoice {
  name: string;
  parsed: ParsedTaskImport;
}

/** Excel often saves CSV as Windows-1252 – try UTF-8 first */
export async function readText(f: Blob): Promise<string> {
  const buf = await f.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/** Recognize Planner Export (column “Bucketname” / “Bucket Name”) – only for the origin */
export const isPlanner = (p: ParsedTaskImport) => !!p.mapping?.some((m) => /bucket/i.test(m.header));

export type ReadResult = { sheets: SheetChoice[]; best: number } | { error: 'tooLarge' | 'oldExcel' | 'empty' | 'unreadable'; detail?: string };

/** Read Excel or CSV file (in the browser; the server only gets the finished plan) */
export async function readImportFile(f: File): Promise<ReadResult> {
  if (f.size > 10 * 1024 * 1024) return { error: 'tooLarge' };
  if (/\.xls$/i.test(f.name)) return { error: 'oldExcel' };
  try {
    let found: SheetChoice[];
    if (/\.xlsx$/i.test(f.name)) {
      const all = await readXlsx(await f.arrayBuffer());
      found = all.map((s) => ({ name: s.name, parsed: toTaskPlan(parseTableImport(s.rows)) })).filter((s) => s.parsed.plan.tasks.length > 0);
    } else {
      const p = toTaskPlan(parseCsvImport(await readText(f)));
      found = p.plan.tasks.length ? [{ name: '', parsed: p }] : [];
    }
    if (!found.length) return { error: 'empty' };
    // Select the sheet with the most tasks
    return { sheets: found, best: found.reduce((best, s, i) => (s.parsed.plan.tasks.length > found[best]!.parsed.plan.tasks.length ? i : best), 0) };
  } catch (err) {
    return { error: 'unreadable', detail: err instanceof XlsxError ? err.message : undefined };
  }
}
