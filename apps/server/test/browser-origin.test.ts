import { beforeAll, expect, it, vi } from 'vitest';
import { dbDescribe, makeApp, resetDatabase, setupInstance } from './helpers.js';
dbDescribe('browser origin boundaries', () => {
  let cookie: string;
  beforeAll(async () => { await resetDatabase(); cookie = (await setupInstance(await makeApp())).cookie; });
  it('rejects a foreign browser before accepting live messages with a valid session', async () => {
    const { wsHandlers } = await import('../src/platform/realtime.js');
    for (const origin of ['https://untrusted.test', 'null', 'http://localhost:3999.attacker.test']) {
      const ws: any = { send: vi.fn(), close: vi.fn() };
      const handlers = wsHandlers(new Headers({ cookie, origin }));
      await handlers.onOpen(new Event('open'), ws);
      await handlers.onMessage(new MessageEvent('message', { data: '{"type":"ping"}' }), ws);
      expect(ws.close).toHaveBeenCalledWith(4403, 'origin-not-allowed');
      expect(ws.send).not.toHaveBeenCalledWith('{"type":"pong"}');
      handlers.onClose();
    }
  });
  it('keeps same-origin live communication working', async () => {
    const { wsHandlers } = await import('../src/platform/realtime.js');
    const ws: any = { send: vi.fn(), close: vi.fn() };
    const handlers = wsHandlers(new Headers({ cookie, origin: 'http://localhost:3999' }));
    await handlers.onOpen(new Event('open'), ws);
    await handlers.onMessage(new MessageEvent('message', { data: '{"type":"ping"}' }), ws);
    expect(ws.close).not.toHaveBeenCalled();
    expect(ws.send).toHaveBeenCalledWith('{"type":"pong"}');
    handlers.onClose();
  });
  it('blocks cross-origin cookie writes before routing while leaving same-origin and non-browser callers available', async () => {
    const app = await makeApp();
    for (const origin of ['https://untrusted.test', 'null']) {
      const r = await app.request('/api/nonexistent-security-probe', { method: 'POST', headers: { cookie, origin } });
      expect(r.status).toBe(403);
    }
    for (const headers of [new Headers({ cookie, origin: 'http://localhost:3999' }), new Headers({ cookie })]) {
      expect((await app.request('/api/nonexistent-security-probe', { method: 'POST', headers })).status).not.toBe(403);
    }
  });
});
