import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('stdio exposes only job tools and never forwards arbitrary fields or exposes the device key', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'werft-mcp-'));
  const key = randomBytes(32).toString('hex');
  const actions = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url !== '/api/agents/v1/work' || req.headers.authorization !== 'Bearer ' + key) return res.writeHead(403).end();
    const { action } = JSON.parse(raw);
    actions.push(action);
    if (actions.length === 1) return res.writeHead(503).end();
    if (action === 'heartbeat') return res.end(JSON.stringify({ ok: true }));
    if (action === 'claim') return res.end(JSON.stringify({ idle: true }));
    res.writeHead(409).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    await rm(home, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const dir = join(home, '.werft-mcp', 'sample');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, createHash('sha256').update(origin).digest('hex') + '.key'), key, { mode: 0o600 });
  const script = fileURLToPath(new URL('./werft-mcp-runner.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, origin, 'serve', 'sample'], { env: { HOME: home }, timeout: 5000 });
  const done = once(child, 'close');
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  let id = 0;
  const send = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
  const call = (name, args = {}) => send('tools/call', { name, arguments: args });
  call('claim_agent_job');
  send('initialize', { protocolVersion: '2025-06-18' });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  send('tools/list');
  call('list_projects');
  call('claim_agent_job', { action: 'result' });
  call('request_review', { runId: randomUUID(), attempt: 1, text: '  ' });
  call('get_task_context', { runId: randomUUID(), attempt: 1 });
  call('claim_agent_job');
  child.stdin.end();
  assert.equal((await done)[0], 0);
  assert.ok(!output.includes(key));
  const responses = output
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(responses.length, 8);
  assert.equal(responses[0].error.code, -32002);
  assert.equal(responses[1].result.serverInfo.name, 'werft-agent');
  const tools = responses[2].result.tools;
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name),
    ['get_task_context']
  );
  for (const response of responses.slice(3, 6)) assert.equal(response.error.code, -32602);
  assert.equal(responses[6].result.isError, true);
  assert.deepEqual(responses[7].result.structuredContent, { idle: true });
  assert.deepEqual(actions, ['heartbeat', 'heartbeat', 'context', 'claim']);
});
