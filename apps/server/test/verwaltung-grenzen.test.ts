import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { config } from '../src/app/config.js';
import { effectiveTrashDays } from '../src/platform/limits.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * 0.154 (ADR 0156): Administration – wirksame Grenzen mit Herkunft, nur senken, Upload genau am Limit und ein Byte
 * darüber, verkürzte Papierkorbfrist ohne Sofortlöschung, Vorgaben nur für neue Freigabelinks, Sicherung nur aus echter
 * Quelle, Versionskonflikt.
 */
dbDescribe('Administration: Grenzen und Speicher', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let ana: { cookie: string; id: string };
  let pid: string;
  const env = { ...process.env };
  const storage = async () => (await client(app, admin).get('/api/admin/storage')).data;
  const limits = async (l: Record<string, unknown>) => {
    const s = await storage();
    return client(app, admin).put('/api/admin/limits', { opId: op(), expectedVersion: s.version, limits: l });
  };
  const upload = (bytes: number) =>
    app.request(`/api/projects/${pid}/files?opId=${op()}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream', 'x-file-name': `d-${bytes}-${op()}.bin`, 'x-werft-upload': '1' },
      body: new Uint8Array(bytes),
    });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await client(app, ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const p = (await client(app, ana.cookie).get(`/api/projects/${pid}`)).data;
    await client(app, ana.cookie).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
  });
  afterAll(() => {
    process.env = env;
  });

  it('nur Instanz-Admins; Servervorgaben mit Herkunft; Sicherung „nicht überwacht“', async () => {
    expect((await client(app, ana.cookie).get('/api/admin/storage')).status).toBe(403);
    const s = await storage();
    expect(s.upload).toMatchObject({ effectiveMb: 50, serverMb: 50, instanceMb: null, origin: 'server', proxyKnown: false });
    expect(s.retention).toMatchObject({ serverDays: config.trashDays, effectiveDays: config.trashDays, origin: 'server' });
    expect(s.timeZone).toEqual({ value: config.timeZone, origin: 'server' });
    expect(s.backup.state).toBe('unmonitored');
    expect(s.paths.find((p: { key: string }) => p.key === 'forms').maxMb).toBe(10);
  });

  it('Upload-Grenze: nur senken; genau am Limit ja, ein Byte darüber nein; Konfiguration nennt sie', async () => {
    expect((await limits({ maxUploadMb: 51 })).status).toBe(422);
    expect((await limits({ maxUploadMb: 0 })).status).toBe(400);
    expect((await limits({ maxUploadMb: 1.5 })).status).toBe(400);
    expect((await limits({ maxUploadMb: 'viel' })).status).toBe(400);
    const r = await limits({ maxUploadMb: 1 });
    expect(r.status).toBe(200);
    expect(r.data.upload).toMatchObject({ effectiveMb: 1, instanceMb: 1, origin: 'instance' });
    expect((await client(app).get('/api/config')).data.maxUploadBytes).toBe(1024 * 1024);
    expect((await upload(1024 * 1024)).status).toBeLessThan(300);
    expect((await upload(1024 * 1024 + 1)).status).toBe(413);
    // Versionskonflikt
    expect((await client(app, admin).put('/api/admin/limits', { opId: op(), expectedVersion: 0, limits: { maxUploadMb: 2 } })).status).toBe(409);
    expect((await limits({ maxUploadMb: null })).data.upload.effectiveMb).toBe(50);
  });

  it('Papierkorbfrist: verkürzt gilt die alte bis „jetzt + neue Frist“; verlängert sofort', async () => {
    const r = await limits({ trashDays: 7 });
    expect(r.data.retention).toMatchObject({ instanceDays: 7, effectiveDays: config.trashDays, protectedDays: config.trashDays, origin: 'instance' });
    expect(effectiveTrashDays(Date.now() + 8 * 86_400_000)).toBe(7);
    const longer = await limits({ trashDays: 60 });
    expect(longer.data.retention).toMatchObject({ effectiveDays: 60, protectedDays: null });
    await limits({ trashDays: null });
  });

  it('Freigabelinks: Vorgaben nur für neue Links; längste Laufzeit begrenzt', async () => {
    const a = client(app, ana.cookie);
    const task = (await a.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Plan' })).data.id;
    const old = (await a.post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: task })).data;
    expect(old.expiresOn).toBeNull();
    expect((await limits({ shareDefaultDays: 30, shareMaxDays: 10 })).status).toBe(422);
    await limits({ shareDefaultDays: 7, shareMaxDays: 30 });
    const today = todayIn(config.timeZone);
    const task2 = (await a.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Plan 2' })).data.id;
    expect((await a.post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: task2 })).data.expiresOn).toBe(addDays(today, 7));
    expect((await a.post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: task2, expiresOn: addDays(today, 31) })).status).toBe(422);
    // bestehender Link blieb unbefristet
    expect(((await a.get(`/api/projects/${pid}/shares`)).data.items as { id: string; expiresOn: string | null }[]).find((x) => x.id === old.id)?.expiresOn).toBeNull();
    await limits({ shareDefaultDays: null, shareMaxDays: null });
  });

  it('Sicherung: Status nur aus angebundener Quelle (ok, alt, fehlgeschlagen)', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'werft-backup-'));
    const file = path.join(dir, 'status.json');
    process.env.WERFT_BACKUP_STATUS_FILE = file;
    await writeFile(file, JSON.stringify({ ok: true, at: new Date().toISOString(), detail: 'restic 1a2b' }));
    expect((await storage()).backup).toMatchObject({ state: 'ok', detail: 'restic 1a2b' });
    await writeFile(file, JSON.stringify({ ok: true, at: new Date(Date.now() - 3 * 86_400_000).toISOString() }));
    expect((await storage()).backup.state).toBe('stale');
    await writeFile(file, JSON.stringify({ ok: false, at: new Date().toISOString() }));
    expect((await storage()).backup.state).toBe('failed');
    await writeFile(file, 'kaputt');
    expect((await storage()).backup.state).toBe('invalid');
    delete process.env.WERFT_BACKUP_STATUS_FILE;
  });
});
