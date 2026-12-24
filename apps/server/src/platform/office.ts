import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * ADR 0130 (Nachprüfung 0.111 U06): Office-Dateien (DOCX, XLSX, PPTX, danach ODT/ODS/ODP) als PDF-Vorschau. Begrenzter
 * Lauf: Größe, Laufzeit, Seitenzahl; eigenes, wegwerfbares LibreOffice-Profil; Netz über einen toten Proxy gesperrt
 * (kein Nachladen externer Inhalte); Makros laufen beim Umwandeln nicht. Kein Versprechen „alle Formate“.
 */
export const OFFICE_EXT = ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'] as const;
export type OfficeFailure = 'unavailable' | 'too_large' | 'encrypted' | 'damaged' | 'timeout' | 'too_many_pages';

const bin = () => process.env.WERFT_OFFICE_BIN ?? 'soffice';
export const maxBytes = () => Number(process.env.WERFT_PREVIEW_MAX_MB ?? 25) * 1024 * 1024;
const MAX_PAGES = () => Number(process.env.WERFT_PREVIEW_MAX_PAGES ?? 300);
const TIMEOUT = () => Number(process.env.WERFT_PREVIEW_TIMEOUT_S ?? 60) * 1000;

export const officeExt = (name: string) => {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return (OFFICE_EXT as readonly string[]).includes(ext) ? (ext as (typeof OFFICE_EXT)[number]) : null;
};

let version: string | null | undefined;
/** Umwandler vorhanden? (einmal geprüft) – `WERFT_OFFICE_PREVIEW=off` schaltet die Vorschau ab */
export function converter(): string | null {
  if (process.env.WERFT_OFFICE_PREVIEW === 'off') return null;
  if (version === undefined) {
    const r = spawnSync(bin(), ['--version'], { timeout: 20_000, encoding: 'utf8' });
    version = r.status === 0 ? (r.stdout.trim().split('\n')[0] ?? 'LibreOffice') : null;
  }
  return version;
}

/** Blätter einer Tabellenmappe (XLSX: xl/workbook.xml, ODS: content.xml) – für eine verständliche Blattliste */
export function sheetNames(data: Uint8Array, ext: string): string[] | null {
  const entry = ext === 'xlsx' ? 'xl/workbook.xml' : ext === 'ods' ? 'content.xml' : null;
  if (!entry) return null;
  const xml = zipEntry(Buffer.from(data), entry);
  if (!xml) return null;
  const re = ext === 'xlsx' ? /<sheet\b[^>]*\bname="([^"]*)"/g : /<table:table\b[^>]*\btable:name="([^"]*)"/g;
  const dec = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return [...xml.matchAll(re)].map((m) => dec(m[1]!)).slice(0, 200);
}

/** Einen Eintrag aus einem ZIP lesen (Zentralverzeichnis; nur „stored“ und „deflate“) */
function zipEntry(buf: Buffer, name: string): string | null {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return null;
  let p = buf.readUInt32LE(eocd + 16);
  const n = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < n && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      try {
        return (method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: 20 * 1024 * 1024 })).toString('utf8');
      } catch {
        return null;
      }
    }
    p += 46 + nameLen + extra + comment;
  }
  return null;
}

export async function toPdf(data: Uint8Array, ext: string): Promise<{ ok: true; pdf: Buffer; pages: number } | { ok: false; reason: OfficeFailure }> {
  if (!converter()) return { ok: false, reason: 'unavailable' };
  if (data.byteLength > maxBytes()) return { ok: false, reason: 'too_large' };
  // Verschlüsselte OOXML-Dateien sind OLE-Container, keine ZIP-Archive
  if (data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0) return { ok: false, reason: 'encrypted' };
  if (!(data[0] === 0x50 && data[1] === 0x4b)) return { ok: false, reason: 'damaged' };
  const dir = path.join(os.tmpdir(), `werft-office-${randomUUID()}`);
  await mkdir(path.join(dir, 'out'), { recursive: true });
  try {
    const input = path.join(dir, `in.${ext}`);
    await writeFile(input, data);
    const code = await new Promise<number | 'timeout'>((resolve) => {
      const child = spawn(bin(), ['--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', 'pdf', '--outdir', path.join(dir, 'out'), input], {
        // kein Nachladen externer Inhalte: alle Verbindungen laufen gegen einen toten Proxy
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', no_proxy: '', SAL_USE_VCLPLUGIN: 'svp' },
        stdio: 'ignore',
        detached: true,
      });
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          /* schon beendet */
        }
        resolve('timeout');
      }, TIMEOUT());
      child.on('exit', (c) => (clearTimeout(timer), resolve(c ?? 1)));
      child.on('error', () => (clearTimeout(timer), resolve(1)));
    });
    if (code === 'timeout') return { ok: false, reason: 'timeout' };
    const pdf = await readFile(path.join(dir, 'out', 'in.pdf')).catch(() => null);
    if (!pdf || code !== 0) return { ok: false, reason: 'damaged' };
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
    if (pages > MAX_PAGES()) return { ok: false, reason: 'too_many_pages' };
    return { ok: true, pdf, pages };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ---------- ADR 0329: plain text of a file for the AI („Dateien verstehen“) ---------- */

export type TextFailure = OfficeFailure | 'unsupported' | 'empty';
const PLAIN = ['txt', 'md', 'csv', 'json', 'xml', 'html', 'htm', 'ics', 'vtt', 'srt'];
export const TEXT_EXT = [...PLAIN, 'pdf', ...OFFICE_EXT] as const;

function run(cmd: string, args: string[], dir: string, capture = false): Promise<{ code: number | 'timeout'; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', no_proxy: '', SAL_USE_VCLPLUGIN: 'svp' },
      stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'],
      detached: true,
    });
    let out = '';
    child.stdout?.on('data', (c: Buffer) => {
      if (out.length < 2_000_000) out += c.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* schon beendet */
      }
      resolve({ code: 'timeout', out });
    }, TIMEOUT());
    child.on('exit', (c) => (clearTimeout(timer), resolve({ code: c ?? 1, out })));
    child.on('error', () => (clearTimeout(timer), resolve({ code: 1, out })));
  });
}

async function pdfText(pdf: Uint8Array, dir: string): Promise<string | null> {
  const input = path.join(dir, 'text.pdf');
  await writeFile(input, pdf);
  const r = await run(process.env.WERFT_PDFTOTEXT_BIN ?? 'pdftotext', ['-enc', 'UTF-8', '-l', '80', input, '-'], dir, true);
  return r.code === 0 ? r.out : null;
}

/** Text of a file (PDF via pdftotext, Office documents via LibreOffice, plain text as is) – at most `limit` characters */
export async function toText(data: Uint8Array, name: string, limit = 60_000): Promise<{ ok: true; text: string; truncated: boolean } | { ok: false; reason: TextFailure }> {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (data.byteLength > maxBytes()) return { ok: false, reason: 'too_large' };
  const done = (t: string | null): { ok: true; text: string; truncated: boolean } | { ok: false; reason: TextFailure } => {
    const text = (t ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return { ok: false, reason: 'empty' };
    return { ok: true, text: text.slice(0, limit), truncated: text.length > limit };
  };
  if (PLAIN.includes(ext)) return done(Buffer.from(data).toString('utf8').replace(/<[^>]+>/g, ext.startsWith('htm') ? ' ' : '$&'));
  const dir = path.join(os.tmpdir(), `werft-text-${randomUUID()}`);
  await mkdir(path.join(dir, 'out'), { recursive: true });
  try {
    if (ext === 'pdf') return done(await pdfText(data, dir));
    const office = officeExt(name);
    if (!office) return { ok: false, reason: 'unsupported' };
    if (!converter()) return { ok: false, reason: 'unavailable' };
    if (data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0) return { ok: false, reason: 'encrypted' };
    if (office === 'pptx' || office === 'odp') {
      const r = await toPdf(data, office);
      return r.ok ? done(await pdfText(r.pdf, dir)) : { ok: false, reason: r.reason };
    }
    const input = path.join(dir, `in.${office}`);
    await writeFile(input, data);
    const target = office === 'xlsx' || office === 'ods' ? 'csv:Text - txt - csv (StarCalc):44,34,76,1' : 'txt:Text (encoded):UTF8';
    const r = await run(bin(), ['--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', target, '--outdir', path.join(dir, 'out'), input], dir);
    if (r.code === 'timeout') return { ok: false, reason: 'timeout' };
    const out = await readFile(path.join(dir, 'out', office === 'xlsx' || office === 'ods' ? 'in.csv' : 'in.txt'), 'utf8').catch(() => null);
    return out === null ? { ok: false, reason: 'damaged' } : done(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
