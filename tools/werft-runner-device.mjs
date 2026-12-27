import { setTimeout as sleep } from 'node:timers/promises';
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

  async function request(path, body, signal) {
    const payload = JSON.stringify(body);
    const url = new URL('/api/agents/v1/' + path, base);
    // Retry transport only, keeping the operation ID and never rerunning the model.
    for (let delay = 1000; ; delay = Math.min(30000, delay * 2)) {
      let res;
      try {
        res = await fetch(url, {
          method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
          headers: { 'content-type': 'application/json', ...(path === 'work' ? { authorization: 'Bearer ' + key } : {}) },
          body: payload,
        });
        if (res.ok) return await res.json();
      } catch {
        res = undefined;
      }
      await res?.body?.cancel().catch(() => undefined);
      if (res?.status === 409 && path === 'work') return { cancelled: true };
      if (res?.status === 403 && path === 'work') {
        console.error('Runner HTTP 403: access denied. Check device authorization before restarting.');
        // A clean stop prevents Compose from restarting a revoked device.
        process.exit(0);
      }
      if (res && res.status !== 429 && res.status < 500) throw Error('Runner HTTP ' + res.status);
      // A pairing code is single-use. Background timers must not queue overlapping retries.
      if (path !== 'work') throw Error('Pairing not confirmed. Check Werft before trying again.');
      console.error('Werft temporarily unavailable. Retrying in ' + delay / 1000 + 's.');
      await sleep(delay, undefined, { signal });
    }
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
  return (action, fields = {}, signal) => request('work', { opId: randomUUID(), action, ...fields }, signal);
}
