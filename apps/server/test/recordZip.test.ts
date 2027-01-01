import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, expect, it, vi } from 'vitest';
import { config } from '../src/app/config.js';
import { recordZip } from '../src/modules/projects/recordZip.js';

vi.mock('../src/app/config.js', async () => ({
  config: { dataDir: await mkdtemp(join(tmpdir(), 'record-test-')) },
}));
vi.mock('../src/platform/files.js', () => ({
  open: async (key: string) => {
    if (key === 'missing') throw new Error('not found');
    return { stream: new Blob(['sample']).stream() };
  },
}));
afterAll(async () => rm(config.dataDir, { recursive: true, force: true }));

const file = { entry: 'CURRENT/sample', storageKey: 'key', size: 6,
  sha256: createHash('sha256').update('sample').digest('hex') };

it('writes readable independent archives and releases the temporary names', async () => {
  const archives = await Promise.all([1, 2].map(() => recordZip([file], { 'INDEX.txt': Buffer.from('index') }, new AbortController().signal)));
  await archives[0]!.body.cancel();
  const archive = archives[1]!;
  const bytes = new Uint8Array(await new Response(archive.body).arrayBuffer());
  expect(bytes.length).toBe(archive.size);
  const entries = unzipSync(bytes);
  expect(Buffer.from(entries[file.entry]!).toString()).toBe('sample');
  expect(Buffer.from(entries['INDEX.txt']!).toString()).toBe('index');
  expect(await readdir(join(config.dataDir, 'tmp'))).toEqual([]);
});

it.each([{ size: 7 }, { size: 5 }, { sha256: 'wrong' }, { storageKey: 'missing' }])(
  'rejects invalid storage before returning a response (%j)', async change => {
    await expect(recordZip([{ ...file, ...change }], {}, new AbortController().signal)).rejects.toMatchObject({ status: 422 });
    expect(await readdir(join(config.dataDir, 'tmp'))).toEqual([]);
  },
);
