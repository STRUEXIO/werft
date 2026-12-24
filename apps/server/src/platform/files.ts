import { createHash, randomUUID } from 'node:crypto';
import { effectiveUploadMb } from './limits.js';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AwsClient } from 'aws4fetch';
import { config } from '../app/config.js';
import { AppError } from '../app/errors.js';

/**
 * Dateispeicher. Schlüssel sind `<workspace>/<id>`, nie von außen gewählt. Hochladen läuft in eine temporäre Datei (mit
 * Größengrenze und Prüfsumme); erst die fachliche Operation übernimmt sie unter ihrem Schlüssel.
 * ADR 0276: zwei Treiber hinter derselben Schnittstelle – das Volume unter `WERFT_DATA_DIR/files` (Standard) oder ein
 * S3-kompatibler Speicher (`WERFT_S3_*`, z. B. AWS, MinIO, Hetzner, IONOS). Temporäre Uploads und abgeleitete Bildvorschauen
 * bleiben lokal je Prozess (wiederherstellbar).
 */
const root = () => path.join(config.dataDir, 'files');
const tmpDir = () => path.join(config.dataDir, 'tmp');
const safeKey = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

function pathOf(key: string): string {
  if (!safeKey.test(key)) throw new Error(`Ungültiger Dateischlüssel: ${key}`);
  return path.join(root(), key);
}

/** Abgeleiteter Cache (Bildvorschauen), ausschließlich mit intern geprüften Speicherschlüsseln */
export function imageCachePath(key: string): string {
  pathOf(key);
  return path.join(config.dataDir, 'image-previews', 'v1', key);
}

/** ADR 0276/0280: S3-compatible target (from the environment or the administration) */
export type S3Config = NonNullable<typeof config.s3>;
const uuid = /^[0-9a-f-]{36}$/;

interface Driver {
  name: 'volume' | 's3';
  /** all stored keys (moving between storages) */
  list(): AsyncIterable<string>;
  put(tmpPath: string, key: string, size: number): Promise<void>;
  size(key: string): Promise<number | null>;
  get(key: string, range?: { start: number; end: number }): Promise<{ stream: ReadableStream; size: number }>;
  remove(key: string): Promise<void>;
  copy(fromKey: string, toKey: string): Promise<boolean>;
}

const volume: Driver = {
  name: 'volume',
  async *list() {
    const dirs = await readdir(root()).catch(() => [] as string[]);
    for (const d of dirs) {
      if (!uuid.test(d)) continue;
      for (const f of await readdir(path.join(root(), d)).catch(() => [] as string[])) if (uuid.test(f)) yield `${d}/${f}`;
    }
  },
  async put(tmpPath, key) {
    const target = pathOf(key);
    await mkdir(path.dirname(target), { recursive: true });
    await rename(tmpPath, target);
  },
  async size(key) {
    const p = pathOf(key);
    try {
      return (await stat(p)).size;
    } catch {
      return null;
    }
  },
  async get(key, range) {
    const p = pathOf(key);
    const s = await stat(p);
    return { stream: Readable.toWeb(createReadStream(p, range)) as ReadableStream, size: s.size };
  },
  async remove(key) {
    await rm(pathOf(key), { force: true });
  },
  async copy(fromKey, toKey) {
    try {
      await stat(pathOf(fromKey));
    } catch {
      return false;
    }
    const target = pathOf(toKey);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(pathOf(fromKey), target);
    return true;
  },
};

/** ADR 0276: S3 über signierte HTTP-Anfragen (SigV4, aws4fetch) – PUT, GET mit Bereich, HEAD, DELETE, Kopie */
function s3Driver(c: S3Config): Driver {
  const client = new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, service: 's3' });
  const base = c.endpoint.replace(/\/+$/, '');
  const objectPath = (key: string) => {
    pathOf(key);
    return (c.prefix ? `${c.prefix}/` : '') + key;
  };
  const url = (key: string) => {
    const k = objectPath(key).split('/').map(encodeURIComponent).join('/');
    if (c.pathStyle) return `${base}/${c.bucket}/${k}`;
    const u = new URL(base);
    return `${u.protocol}//${c.bucket}.${u.host}/${k}`;
  };
  const fail = async (r: Response, what: string) => {
    const text = await r.text().catch(() => '');
    throw new Error(`S3 ${what}: ${r.status} ${text.slice(0, 200)}`);
  };
  const bucketUrl = () => {
    if (c.pathStyle) return `${base}/${c.bucket}`;
    const u = new URL(base);
    return `${u.protocol}//${c.bucket}.${u.host}`;
  };
  return {
    name: 's3',
    async *list() {
      const prefix = c.prefix ? `${c.prefix}/` : '';
      let token: string | null = null;
      do {
        const q = new URLSearchParams({ 'list-type': '2', 'max-keys': '1000', ...(prefix ? { prefix } : {}), ...(token ? { 'continuation-token': token } : {}) });
        const r = await client.fetch(`${bucketUrl()}/?${q}`);
        if (!r.ok) await fail(r, 'LIST');
        const xml = await r.text();
        for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
          const key = m[1]!.slice(prefix.length);
          if (m[1]!.startsWith(prefix) && safeKey.test(key)) yield key;
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? (/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1]?.replace(/&amp;/g, '&') ?? null) : null;
      } while (token);
    },
    async put(tmpPath, key, size) {
      const r = await client.fetch(url(key), {
        method: 'PUT',
        body: Readable.toWeb(createReadStream(tmpPath)) as unknown as BodyInit,
        headers: { 'content-length': String(size), 'content-type': 'application/octet-stream', 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
        // Node fetch: streamed request bodies need half duplex
        duplex: 'half',
      } as RequestInit);
      if (!r.ok) await fail(r, 'PUT');
      await r.arrayBuffer().catch(() => undefined);
      await rm(tmpPath, { force: true });
    },
    async size(key) {
      const r = await client.fetch(url(key), { method: 'HEAD' });
      if (r.status === 404) return null;
      if (!r.ok) await fail(r, 'HEAD');
      return Number(r.headers.get('content-length') ?? '0');
    },
    async get(key, range) {
      const total = await this.size(key);
      if (total === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      const r = await client.fetch(url(key), { headers: range ? { range: `bytes=${range.start}-${range.end}` } : {} });
      if (!r.ok || !r.body) await fail(r, 'GET');
      return { stream: r.body!, size: total };
    },
    async remove(key) {
      const r = await client.fetch(url(key), { method: 'DELETE' });
      if (!r.ok && r.status !== 404) await fail(r, 'DELETE');
      await r.arrayBuffer().catch(() => undefined);
    },
    async copy(fromKey, toKey) {
      if ((await this.size(fromKey)) === null) return false;
      const source = `/${c.bucket}/${objectPath(fromKey).split('/').map(encodeURIComponent).join('/')}`;
      const r = await client.fetch(url(toKey), { method: 'PUT', headers: { 'x-amz-copy-source': source } });
      const text = await r.text().catch(() => '');
      // S3 can answer 200 with an error document for copies
      if (!r.ok || /<Error>/.test(text)) throw new Error(`S3 COPY: ${r.status} ${text.slice(0, 200)}`);
      return true;
    },
  };
}

/** Copy one object between two drivers through a temporary file (works for every pair) */
async function transfer(from: Driver, to: Driver, fromKey: string, toKey: string): Promise<boolean> {
  if ((await from.size(fromKey)) === null) return false;
  const { stream, size } = await from.get(fromKey);
  await mkdir(tmpDir(), { recursive: true });
  const tmpPath = path.join(tmpDir(), randomUUID());
  try {
    await pipeline(Readable.fromWeb(stream as never), createWriteStream(tmpPath));
    if ((await stat(tmpPath)).size !== size) throw new Error(`Unvollständig übertragen: ${fromKey}`);
    await to.put(tmpPath, toKey, size);
  } finally {
    await rm(tmpPath, { force: true });
  }
  return true;
}

/**
 * ADR 0280: while files move to a new storage, the new one is primary (all writes) and the previous one answers reads
 * for files not moved yet. Deleting removes from both; copying takes the source from wherever it is.
 */
function fallback(primary: Driver, previous: Driver): Driver {
  const where = async (key: string) => ((await primary.size(key)) !== null ? primary : (await previous.size(key)) !== null ? previous : null);
  return {
    name: primary.name,
    list: () => primary.list(),
    put: (tmpPath, key, size) => primary.put(tmpPath, key, size),
    async size(key) {
      return (await primary.size(key)) ?? (await previous.size(key));
    },
    async get(key, range) {
      return ((await where(key)) ?? primary).get(key, range);
    },
    async remove(key) {
      await primary.remove(key);
      await previous.remove(key).catch((e) => console.warn('Datei im vorigen Speicher nicht gelöscht', key, e instanceof Error ? e.message : e));
    },
    async copy(fromKey, toKey) {
      const src = await where(fromKey);
      if (!src) return false;
      return src === primary ? primary.copy(fromKey, toKey) : transfer(previous, primary, fromKey, toKey);
    },
  };
}

export type StorageSpec = S3Config | 'volume';
/** ADR 0280: storage chosen in the administration (ignored while WERFT_S3_* is set – the environment wins) */
let chosen: { active: StorageSpec; previous: StorageSpec | null } | null = null;
const make = (s: StorageSpec): Driver => (s === 'volume' ? volume : s3Driver(s));

let driver: Driver | null = null;
const store = (): Driver =>
  (driver ??= config.s3 ? s3Driver(config.s3) : chosen ? (chosen.previous ? fallback(make(chosen.active), make(chosen.previous)) : make(chosen.active)) : volume);
/** Für Tests und die Verwaltung: welcher Speicher aktiv ist */
export const storageKind = () => store().name;
/** Für Tests: Treiber neu aus der Konfiguration bestimmen */
export function resetStorageDriver() {
  driver = null;
}
/** ADR 0280: apply the storage from the administration (called when settings load or change, in every process) */
export function configureStorage(next: { active: StorageSpec; previous: StorageSpec | null } | null) {
  if (JSON.stringify(next) === JSON.stringify(chosen)) return;
  chosen = next;
  driver = null;
}

/**
 * ADR 0280: move every file of the previous storage that the new one lacks. Idempotent (resumes after a restart);
 * files stay in the previous storage (removing them is a separate, deliberate step of the operator).
 */
export async function moveStoredFiles(active: StorageSpec, previous: StorageSpec, progress: (p: { total: number; copied: number; skipped: number; failed: number }) => Promise<void>) {
  const to = make(active);
  const from = make(previous);
  const keys: string[] = [];
  for await (const k of from.list()) keys.push(k);
  const p = { total: keys.length, copied: 0, skipped: 0, failed: 0 };
  await progress(p);
  let next = 0;
  let last = Date.now();
  const worker = async () => {
    while (next < keys.length) {
      const key = keys[next++]!;
      try {
        if ((await to.size(key)) !== null) p.skipped++;
        else if (await transfer(from, to, key, key)) p.copied++;
        else p.skipped++; // deleted meanwhile
      } catch (e) {
        p.failed++;
        console.warn('Datei nicht übertragen', key, e instanceof Error ? e.message : e);
      }
      if (Date.now() - last > 2000) {
        last = Date.now();
        await progress(p);
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  await progress(p);
  return p;
}

/** ADR 0280: check a storage before it is used – write, size, read back, delete a small test object */
export async function checkStorage(spec: StorageSpec): Promise<string | null> {
  const d = make(spec);
  const key = `00000000-0000-0000-0000-000000000000/${randomUUID()}`;
  const data = Buffer.from(`werft storage check ${new Date().toISOString()}`);
  try {
    await mkdir(tmpDir(), { recursive: true });
    const tmpPath = path.join(tmpDir(), randomUUID());
    await pipeline(Readable.from([data]), createWriteStream(tmpPath));
    await d.put(tmpPath, key, data.byteLength);
    await rm(tmpPath, { force: true });
    if ((await d.size(key)) !== data.byteLength) return 'Die Testdatei hat nach dem Schreiben eine falsche Größe.';
    const chunks: Buffer[] = [];
    for await (const chunk of Readable.fromWeb((await d.get(key)).stream as never)) chunks.push(Buffer.from(chunk as Uint8Array));
    if (!Buffer.concat(chunks).equals(data)) return 'Die Testdatei kam nicht unverändert zurück.';
    await d.remove(key);
    for await (const _ of d.list()) break; // listing must be allowed (moving files)
    return null;
  } catch (e) {
    await d.remove(key).catch(() => undefined);
    return e instanceof Error ? e.message.slice(0, 300) : String(e);
  }
}

export interface Upload {
  tmpPath: string;
  size: number;
  sha256: string;
}

/** 0.154: wirksame Grenze (Servervorgabe, ggf. von der Instanz gesenkt) */
export const maxUploadBytes = () => effectiveUploadMb() * 1024 * 1024;

/** Request-Body in eine temporäre Datei schreiben; bricht bei Überschreiten der Grenze mit 413 ab */
export async function receive(body: ReadableStream<Uint8Array> | null, limit = maxUploadBytes()): Promise<Upload> {
  if (!body) throw new AppError(400, 'bad_request', 'Keine Datei empfangen.');
  await mkdir(tmpDir(), { recursive: true });
  const tmpPath = path.join(tmpDir(), randomUUID());
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > limit) return cb(new AppError(413, 'unprocessable', `Die Datei ist größer als ${Math.round(limit / 1024 / 1024)} MB.`));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as never), meter, createWriteStream(tmpPath));
  } catch (err) {
    await rm(tmpPath, { force: true });
    throw err instanceof AppError ? err : new AppError(400, 'bad_request', 'Die Übertragung wurde unterbrochen.');
  }
  if (size === 0) {
    await rm(tmpPath, { force: true });
    throw new AppError(400, 'bad_request', 'Die Datei ist leer.');
  }
  return { tmpPath, size, sha256: hash.digest('hex') };
}

/** Inhalt aus dem Speicher (z. B. Mail-Anhang, ADR 0065) unter einem Schlüssel ablegen */
export async function storeBuffer(data: Uint8Array, key: string): Promise<{ size: number; sha256: string }> {
  await mkdir(tmpDir(), { recursive: true });
  const tmpPath = path.join(tmpDir(), randomUUID());
  await pipeline(Readable.from([Buffer.from(data)]), createWriteStream(tmpPath));
  await store().put(tmpPath, key, data.byteLength);
  return { size: data.byteLength, sha256: createHash('sha256').update(data).digest('hex') };
}

/** Temporäre Datei unter ihrem endgültigen Schlüssel ablegen */
export async function commit(tmpPath: string, key: string): Promise<void> {
  await store().put(tmpPath, key, (await stat(tmpPath)).size);
}

export async function discard(tmpPath: string): Promise<void> {
  await rm(tmpPath, { force: true });
}

/** Größe; fehlt die Datei, wirft es wie bisher (ENOENT) */
export async function fileSize(key: string): Promise<number> {
  const n = await store().size(key);
  if (n === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return n;
}

export async function exists(key: string): Promise<boolean> {
  pathOf(key);
  return (await store().size(key)) !== null;
}

export async function open(key: string, range?: { start: number; end: number }): Promise<{ stream: ReadableStream; size: number }> {
  return store().get(key, range);
}

/** Ganze Datei in den Speicher lesen (Vorschauen, Textbearbeitung) – nur für begrenzte Größen gedacht */
export async function readAll(key: string): Promise<Buffer> {
  const { stream } = await store().get(key);
  const chunks: Buffer[] = [];
  for await (const chunk of Readable.fromWeb(stream as never)) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

export async function remove(key: string): Promise<void> {
  await store().remove(key);
  await rm(imageCachePath(key), { recursive: true, force: true });
}

/** Gespeicherte Datei unter neuem Schlüssel ablegen (Projekt duplizieren, P17); fehlt die Quelle, false */
export async function copy(fromKey: string, toKey: string): Promise<boolean> {
  return store().copy(fromKey, toKey);
}
