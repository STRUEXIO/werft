import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';

const hash = (value) => createHash('sha256').update(value).digest('hex');

export async function connect(device, directory) {
  const mode = process.env.WERFT_RUNNER_MODE ?? 'interactive';
  if (!['interactive', 'pair', 'serve'].includes(mode) || (mode !== 'interactive' && !directory)) throw Error('Invalid runner mode or missing state');
  const base = URL.parse(process.argv[2]);
  if (
    !base ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    !(base.protocol === 'https:' || (base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)))
  )
    throw Error('Expected a trusted HTTPS origin or loopback test server');

  let file, key;
  if (directory) {
    const dir = resolve(directory);
    await mkdir(dir, { mode: 0o700, recursive: true });
    const info = await lstat(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077) throw Error('Use a private state directory (0700)');
    file = join(dir, hash(base.origin) + '.key');
    const prior = await lstat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (prior) {
      if (!prior.isFile() || prior.uid !== process.getuid() || prior.mode & 0o077) throw Error('Unsafe device file');
      key = await readFile(file, 'utf8');
      if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid device file');
    }
  }

  async function request(path, body) {
    const res = await fetch(new URL('/api/agents/v1/' + path, base), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', ...(path === 'work' ? { authorization: 'Bearer ' + key } : {}) },
      body: JSON.stringify(body),
    }).catch(() => {
      throw Error('Werft unreachable. Check the URL, network and TLS certificate.');
    });
    if (res.status === 409 && path === 'work') return { cancelled: true };
    if (!res.ok) throw Error('Runner HTTP ' + res.status);
    return res.json();
  }

  if (!key) {
    if (mode === 'serve') throw Error('No device for this origin. Run the pairing command first.');
    const terminal = createInterface({ input: process.stdin, terminal: !!process.stdin.isTTY });
    process.stdout.write('Pairing code: ');
    const code = (await terminal.question('')).trim();
    terminal.close();
    if (!/^[a-f0-9]{16}$/.test(code)) throw Error('Invalid pairing code');
    key = randomBytes(32).toString('hex');
    const paired = await request('redeem', { code, device, credential: hash(key) });
    if (!paired.pending) throw Error('Pairing failed');
    if (file) await writeFile(file, key, { mode: 0o600, flag: 'wx' });
  }
  if (mode !== 'serve') console.log('Verify in Werft:', hash(key).slice(0, 10));
  if (mode === 'pair') return null;
  return (action, fields = {}) => request('work', { opId: randomUUID(), action, ...fields });
}
