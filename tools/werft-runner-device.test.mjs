import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

for (const kind of ['mock', 'codex']) {
  test(kind + ' pairs once, persists a private key and stops when revoked', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'werft-runner-'));
    const code = randomBytes(8).toString('hex');
    const retries = [];
    let paired = 0, claims = 0, credential;
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      if (req.url === '/api/agents/v1/redeem' && data.code === code && !req.headers.authorization) {
        paired++;
        credential = data.credential;
        res.end(JSON.stringify({ pending: true }));
        return;
      }
      const digest = createHash('sha256').update((req.headers.authorization ?? '').slice(7)).digest('hex');
      if (digest === credential && data.action === 'claim') {
        claims++;
        if (kind === 'mock' && claims === 1) return res.end(JSON.stringify({ runId: 'test', attempt: 1, title: 'Test', answer: 'Team' }));
      }
      if (data.action === (kind === 'mock' ? 'result' : 'claim') && retries.length < 4) {
        retries.push(body);
        if (retries.length === 1) return req.socket.destroy();
        if (retries.length === 2) return res.writeHead(429).end();
        if (retries.length === 3) return res.writeHead(503).end();
      }
      res.writeHead(403).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function run(mode, url = origin) {
      const file = fileURLToPath(new URL('./werft-' + kind + '-runner.mjs', import.meta.url));
      const child = spawn(process.execPath, [file, url, dir], { env: { WERFT_RUNNER_MODE: mode }, timeout: 15000 });
      let log = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { log += data; });
      const closed = once(child, 'close');
      child.stdin.end(mode === 'pair' ? code + '\n' : '');
      const [status] = await closed;
      assert.ok(!log.includes(code));
      assert.ok(!/[a-f0-9]{64}/.test(log));
      return { status, log };
    }
    assert.notEqual((await run('serve')).status, 0);
    assert.equal((await run('pair')).status, 0);
    assert.equal((await run('pair')).status, 0);
    assert.equal(paired, 1);
    const files = await readdir(dir);
    assert.equal(files.length, 1);
    assert.equal((await stat(join(dir, files[0]))).mode & 0o777, 0o600);
    assert.match((await run('serve', 'https://other.invalid')).log, /No device/);
    const stopped = await run('serve');
    assert.equal(stopped.status, 0);
    assert.match(stopped.log, /Retrying in 1s.*Retrying in 2s.*Retrying in 4s.*HTTP 403/s);
    assert.equal(retries.length, 4);
    assert.equal(new Set(retries).size, 1);
    assert.equal(claims, kind === 'mock' ? 1 : 4);
  });
}
