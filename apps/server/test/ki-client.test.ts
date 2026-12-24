import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { complete, converse, providerReason } from '../src/modules/ai/client.js';

/** 0.306.1: newer OpenAI models refuse `max_tokens`/`temperature` – Werft retries once with `max_completion_tokens` */
describe('KI-Schnittstelle (Parameter)', () => {
  let server: Server;
  let base = '';
  const bodies: Record<string, unknown>[] = [];
  let mode: 'modern' | 'bad' | 'quota' | 'claude' | 'searcher' = 'modern';
  beforeAll(async () => {
    server = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const body = JSON.parse(b) as Record<string, unknown>;
        bodies.push(body);
        res.setHeader('content-type', 'application/json');
        // a model that keeps searching as long as it may – answers only when tools are switched off
        if (mode === 'searcher') {
          const none = (body.tool_choice as { type?: string } | undefined)?.type === 'none';
          if (!body.tools) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Requests which include `tool_use` or `tool_result` blocks must define tools.' } }));
          }
          if (none) return res.end(JSON.stringify({ content: [{ type: 'text', text: 'Zusammenfassung' }], stop_reason: 'end_turn' }));
          return res.end(JSON.stringify({ content: [{ type: 'tool_use', id: `t${bodies.length}`, name: 'search', input: { query: 'x' } }], stop_reason: 'tool_use' }));
        }
        if (mode === 'claude') {
          if ('temperature' in body) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: '`temperature` is deprecated for this model.' } }));
          }
          return res.end(JSON.stringify({ content: [{ type: 'text', text: 'Hallo Claude' }], stop_reason: 'end_turn' }));
        }
        if (mode === 'quota') {
          res.statusCode = 429;
          return res.end(JSON.stringify({ error: { message: 'You exceeded your current quota, please check your plan and billing details.' } }));
        }
        if (mode === 'bad') {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: { message: 'The model `gpt-x` does not exist. Key sk-abcdefghijklmnop' } }));
        }
        if ('max_tokens' in body) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error' } }));
        }
        res.end(JSON.stringify({ choices: [{ message: { content: 'Hallo' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  });
  afterAll(() => server?.close());

  it('wiederholt mit max_completion_tokens und ohne temperature', async () => {
    const c = { kind: 'openai' as const, baseUrl: base, model: 'gpt-6.1-terra', key: 'sk-test' };
    expect(await complete('sys', 'text', 900, c)).toBe('Hallo');
    expect(bodies.at(-2)).toMatchObject({ max_tokens: 900, temperature: 0.2 });
    expect(bodies.at(-1)).toMatchObject({ max_completion_tokens: 4000 });
    expect(bodies.at(-1)).not.toHaveProperty('temperature');
    expect(bodies.at(-1)).not.toHaveProperty('max_tokens');
  });

  it('Claude: wiederholt ohne temperature, behält max_tokens', async () => {
    mode = 'claude';
    const c = { kind: 'anthropic' as const, baseUrl: base, model: 'claude-opus-5-5', key: 'sk-ant-test' };
    expect(await complete('sys', 'text', 900, c)).toBe('Hallo Claude');
    expect(bodies.at(-2)).toMatchObject({ max_tokens: 900, temperature: 0.2 });
    expect(bodies.at(-1)).toMatchObject({ max_tokens: 900 });
    expect(bodies.at(-1)).not.toHaveProperty('temperature');
    mode = 'modern';
  });

  it('0.371.5: Claude sucht bis zur letzten Runde – dann Werkzeuge definiert, aber gesperrt, und ein Hinweis zum Antworten', async () => {
    mode = 'searcher';
    const before = bodies.length;
    const c = { kind: 'anthropic' as const, baseUrl: base, model: 'claude-opus-5-5', key: 'sk-ant-test' };
    const tool = { name: 'search', description: 'suchen', parameters: { type: 'object', properties: { query: { type: 'string' } } } };
    const r = await converse('sys', [{ role: 'user', text: 'Fass booking.MINT zusammen' }], [tool], async () => 'Treffer', { c, maxRounds: 3 });
    expect(r).toEqual({ text: 'Zusammenfassung', calls: 3 });
    const last = bodies.at(-1)!;
    expect(bodies.length - before).toBe(4);
    expect(last).toMatchObject({ tool_choice: { type: 'none' }, max_tokens: 4000 });
    const lastUser = (last.messages as { role: string; content: { type: string; text?: string }[] }[]).at(-1)!;
    expect(lastUser.content.at(-1)).toMatchObject({ type: 'text' });
    mode = 'modern';
  });

  it('zeigt den Grund des Dienstes (ohne Schlüssel) und erkennt aufgebrauchtes Guthaben', async () => {
    const c = { kind: 'openai' as const, baseUrl: base, model: 'gpt-x', key: 'sk-test' };
    mode = 'bad';
    await expect(complete('sys', 'text', 900, c)).rejects.toThrow(/Fehler 400: The model `gpt-x` does not exist\. Key sk-…$/);
    mode = 'quota';
    await expect(complete('sys', 'text', 900, c)).rejects.toThrow(/Guthaben/);
    expect(providerReason('kein json')).toBe('');
  });
});
