import { parseCsvImport, parseTableImport, toTaskPlan, type ParsedTaskImport } from '@werft/domain';
import { readXlsx, XlsxError } from './xlsx.js';

/** A spreadsheet with recognized tasks (Excel can have several) */
export interface SheetChoice {
  name: string;
  parsed: ParsedTaskImport;
  separate?: ParsedTaskImport;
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
    const now = new Date();
    function choice(name: string, parse: (separate: boolean) => ParsedTaskImport): SheetChoice {
      const parsed = parse(false);
      return { name, parsed, separate: parsed.rows?.some(r => r.checklist) ? parse(true) : undefined };
    }
    let found: SheetChoice[];
    if (/\.xlsx$/i.test(f.name)) {
      const all = await readXlsx(await f.arrayBuffer());
      found = all.map(s => choice(s.name, separate => toTaskPlan(parseTableImport(s.rows, now, separate)))).filter((s) => s.parsed.plan.tasks.length > 0);
    } else {
      const text = await readText(f);
      const sheet = choice('', separate => toTaskPlan(parseCsvImport(text, now, undefined, separate)));
      found = sheet.parsed.plan.tasks.length ? [sheet] : [];
    }
    if (!found.length) return { error: 'empty' };
    // Select the sheet with the most tasks
    return { sheets: found, best: found.reduce((best, s, i) => (s.parsed.plan.tasks.length > found[best]!.parsed.plan.tasks.length ? i : best), 0) };
  } catch (err) {
    return { error: 'unreadable', detail: err instanceof XlsxError ? err.message : undefined };
  }
}
