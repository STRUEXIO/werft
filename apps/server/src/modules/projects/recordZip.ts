import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Zip, ZipPassThrough } from 'fflate';
import { config } from '../../app/config.js';
import { unprocessable } from '../../app/errors.js';
import * as storage from '../../platform/files.js';

export const recordLimit = 2 * 1024 ** 3;
type Source = { entry: string; storageKey: string; size: number; sha256: string };
const invalid = () => unprocessable('Dateifassung fehlt oder konnte nicht geprüft werden.');

export async function recordZip(sources: Source[], metadata: Record<string, Buffer>, signal: AbortSignal) {
  signal.throwIfAborted();
  const dir = join(config.dataDir, 'tmp');
  await mkdir(dir, { recursive: true });
  const path = join(dir, randomUUID());
  const handle = await open(path, 'wx+', 0o600);
  try {
    // Keep only the descriptor so cancellation and process exit both reclaim the file.
    await unlink(path);
    let size = 0;
    const pending: Uint8Array[] = [];
    const zip = new Zip((error, chunk) => {
      if (error) throw error;
      size += chunk.length;
      if (size > recordLimit) throw unprocessable('Projektakte zu groß.');
      pending.push(chunk);
    });
    async function flush() {
      signal.throwIfAborted();
      for (const chunk of pending) await handle.writeFile(chunk);
      pending.length = 0;
    }
    for (const source of sources) {
      signal.throwIfAborted();
      const entry = new ZipPassThrough(source.entry);
      zip.add(entry);
      const hash = createHash('sha256');
      let length = 0;
      const opened = await storage.open(source.storageKey).catch(() => { throw invalid(); });
      const input = Readable.fromWeb(opened.stream as never, { signal });
      for await (const chunk of input) {
        length += chunk.length;
        if (length > source.size) throw invalid();
        hash.update(chunk);
        entry.push(chunk);
        await flush();
      }
      if (length !== source.size || hash.digest('hex') !== source.sha256) throw invalid();
      entry.push(new Uint8Array(), true);
      await flush();
    }
    for (const [name, bytes] of Object.entries(metadata)) {
      const entry = new ZipPassThrough(name);
      zip.add(entry);
      entry.push(bytes, true);
      await flush();
    }
    zip.end();
    await flush();
    const stream = handle.createReadStream({ start: 0, signal });
    return { body: Readable.toWeb(stream, { strategy: { highWaterMark: 2 } }) as ReadableStream<Uint8Array>, size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
