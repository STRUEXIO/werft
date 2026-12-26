import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0221: Mail input (IMAP) in the administration – without environment variables. Only instance admins;
 * password encrypted and never delivered; immediately (project addresses, response addresses); turning off
 * turns off the input.
 */
dbDescribe('Mail inbox in administration', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, member: ReturnType<typeof client>, pid: string;
  const secret = 'imap-geheim-4711';
  const imap = { enabled: true, host: 'imap.example.test', port: 993, security: 'tls', user: 'eingang', mailbox: 'INBOX', address: 'Eingang@Example.test', password: secret };
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); admin = client(app, setup.cookie);
    member = client(app, (await inviteNewUser(app, setup.cookie, setup.workspaceId, 'franzi@werft.test')).cookie);
    pid = (await admin.post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Service' })).data.id;
    const p = (await admin.get(`/api/projects/${pid}`)).data;
    await admin.patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
  });

  it('without setup; only instance admins may store', async () => {
    const s = (await admin.get('/api/admin/settings')).data;
    expect(s.imap).toMatchObject({ enabled: false, hasPassword: false, source: 'environment' });
    expect((await admin.get(`/api/projects/${pid}/intake/channel`)).data.configured).toBe(false);
    expect((await member.put('/api/admin/settings', { opId: op(), expectedVersion: s.version, patch: { imap } })).status).toBe(403);
  });

  it('Invalid information: Plus in the address, missing server', async () => {
    const s = (await admin.get('/api/admin/settings')).data;
    expect((await admin.put('/api/admin/settings', { opId: op(), expectedVersion: s.version, patch: { imap: { ...imap, address: 'eingang+x@example.test' } } })).status).toBe(400);
    expect((await admin.put('/api/admin/settings', { opId: op(), expectedVersion: s.version, patch: { imap: { ...imap, host: '' } } })).status).toBe(400);
  });

  it('save: password hidden, works immediately for project addresses', async () => {
    const s = (await admin.get('/api/admin/settings')).data;
    const r = await admin.put('/api/admin/settings', { opId: op(), expectedVersion: s.version, patch: { imap } });
    expect(r.status).toBe(200);
    expect(r.data.imap).toMatchObject({ enabled: true, host: 'imap.example.test', address: 'eingang@example.test', hasPassword: true, source: 'database' });
    expect(JSON.stringify(r.data)).not.toContain(secret);
    expect(JSON.stringify((await admin.get('/api/admin/settings')).data)).not.toContain(secret);
    const { config } = await import('../src/app/config.js');
    expect(config.imap).toMatchObject({ host: 'imap.example.test', secure: true, user: 'eingang', password: secret, address: 'eingang@example.test' });
    const ch = await admin.put(`/api/projects/${pid}/intake/channel`, { opId: op(), state: 'open' });
    expect(ch.status).toBe(200);
    expect(ch.data.address).toMatch(/^eingang\+[0-9a-f]{20}@example\.test$/);
    // Password is retained when stored without password; SMTP storage leaves IMAP unaffected
    const v = (await admin.get('/api/admin/settings')).data.version;
    const { password: _p, ...withoutPassword } = imap;
    expect((await admin.put('/api/admin/settings', { opId: op(), expectedVersion: v, patch: { imap: { ...withoutPassword, security: 'starttls', port: 143 } } })).data.imap.hasPassword).toBe(true);
    expect(config.imap).toMatchObject({ port: 143, secure: false, starttls: true, password: secret });
    const v2 = (await admin.get('/api/admin/settings')).data.version;
    await admin.put('/api/admin/settings', { opId: op(), expectedVersion: v2, patch: { name: 'Werft Test' } });
    expect(config.imap?.host).toBe('imap.example.test');
  });

  it('Check connection: understandable network cause, without access data', async () => {
    const net = await import('node:net');
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const r = await admin.post('/api/admin/imap/verify', { imap: { ...imap, host: '127.0.0.1', port } });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: false, step: 'connect', code: 'ECONNREFUSED' });
    expect(r.data.message).toContain('127.0.0.1');
    expect(JSON.stringify(r.data)).not.toContain(secret);
    expect((await member.post('/api/admin/imap/verify', {})).status).toBe(403);

    // DNS may be intercepted by the CI runner. Verify the DNS explanation without relying on its resolver.
    const { imapProblem } = await import('../src/modules/intake/mail.js');
    const dns = imapProblem(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }), {
      host: 'imap.example.test', port: 993, mailbox: 'INBOX', secure: true,
    });
    expect(dns).toMatchObject({ step: 'dns', code: 'ENOTFOUND' });
    expect(dns.message).toContain('imap.example.test');
  });

  it('Check connection with form values: login, folder, TLS port, own certificate', async () => {
    const net = await import('node:net');
    const tls = await import('node:tls');
    const fs = await import('node:fs');
    const path = await import('node:path');
    // small IMAP server: LOGIN "wrong" fails, STATUS "Nope" does not exist
    const handler = (s: import('node:net').Socket) => {
      s.write('* OK bereit\r\n');
      let buf = '';
      s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); const [tag, cmd, ...rest] = line.split(' '); const C = (cmd ?? '').toUpperCase();
        if (C === 'CAPABILITY') s.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n`);
        else if (C === 'LOGIN') s.write(rest[0]?.includes('falsch') ? `${tag} NO [AUTHENTICATIONFAILED] Ungültige Anmeldung\r\n` : `${tag} OK angemeldet\r\n`);
        else if (C === 'STATUS') s.write(rest[0]?.includes('Nope') ? `${tag} NO [NONEXISTENT] gibt es nicht\r\n` : `* STATUS INBOX (MESSAGES 3 UNSEEN 1)\r\n${tag} OK\r\n`);
        else if (C === 'LOGOUT') { s.write(`* BYE\r\n${tag} OK\r\n`); s.end(); }
        else s.write(`${tag} OK\r\n`);
      } });
    };
    const plain = net.createServer(handler);
    await new Promise<void>((r) => plain.listen(0, '127.0.0.1', () => r()));
    const port = (plain.address() as { port: number }).port;
    // fixed test key (self-signed, only for this test) – there is no openssl in the CI image
    const fixture = (f: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', f));
    const secure = tls.createServer({ key: fixture('imap-selbst-signiert.key'), cert: fixture('imap-selbst-signiert.crt') }, handler);
    await new Promise<void>((r) => secure.listen(0, '127.0.0.1', () => r()));
    const tport = (secure.address() as { port: number }).port;
    const form = { ...imap, host: '127.0.0.1', port, security: 'starttls', password: 'pw' };
    const verify = async (x: object) => (await admin.post('/api/admin/imap/verify', { imap: x })).data;
    try {
      // STARTTLS is enforced – the test server cannot
      expect(await verify(form)).toMatchObject({ ok: false, step: 'tls' });
      expect(await verify({ ...form, security: 'tls' })).toMatchObject({ ok: false, step: 'tls', code: 'ERR_SSL_WRONG_VERSION_NUMBER' });
      // own certificate: first rejected, accepted with switch
      const self = { ...form, port: tport, security: 'tls' };
      const r1 = await verify(self);
      expect(r1).toMatchObject({ ok: false, step: 'tls', code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
      expect(r1.message).toContain('Eigenes Zertifikat zulassen');
      expect(await verify({ ...self, user: 'falsch', allowSelfSigned: true })).toMatchObject({ ok: false, step: 'login' });
      expect(await verify({ ...self, mailbox: 'Nope', allowSelfSigned: true })).toMatchObject({ ok: false, step: 'mailbox' });
      expect(await verify({ ...self, allowSelfSigned: true })).toEqual({ ok: true, messages: 3, unseen: 1 });
    } finally {
      plain.close(); secure.close();
    }
  });

  it('Turn off: input off', async () => {
    const s = (await admin.get('/api/admin/settings')).data;
    await admin.put('/api/admin/settings', { opId: op(), expectedVersion: s.version, patch: { imap: { ...imap, enabled: false } } });
    const { config } = await import('../src/app/config.js');
    expect(config.imap).toBe(null);
    expect((await admin.get(`/api/projects/${pid}/intake/channel`)).data.configured).toBe(false);
  });
});
