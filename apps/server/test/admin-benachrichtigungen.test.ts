import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0219: Instanz-Admins stellen unter „Personen und Zugänge“ die Benachrichtigungen einer Person ein. Nur
 * Instanz-Admins; Geräte bleiben privat; die Person sieht den Hinweis und kann selbst wieder ändern (Hinweis verschwindet).
 */
dbDescribe('Benachrichtigungen einer Person verwalten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, franzi: ReturnType<typeof client>, ben: ReturnType<typeof client>, franziId: string;
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); admin = client(app, setup.cookie);
    const f = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'franzi@werft.test'); franziId = f.id; franzi = client(app, f.cookie);
    ben = client(app, (await inviteNewUser(app, setup.cookie, setup.workspaceId, 'ben@werft.test')).cookie);
    await franzi.post('/api/me/push', { opId: op(), endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p256dh-schluessel', auth: 'auth-1' }, label: 'Franzis Handy' });
  });

  it('nur Instanz-Admins; unbekannte Person → 404', async () => {
    expect((await ben.get(`/api/admin/users/${franziId}/notify`)).status).toBe(403);
    expect((await ben.patch(`/api/admin/users/${franziId}/notify`, { opId: op(), expectedVersion: 0, patch: { digest: 'off' } })).status).toBe(403);
    expect((await admin.get('/api/admin/users/gibt-es-nicht/notify')).status).toBe(404);
    expect((await admin.patch('/api/admin/users/gibt-es-nicht/notify', { opId: op(), expectedVersion: 0, patch: { digest: 'off' } })).status).toBe(404);
  });

  it('Admin sieht Einstellungen ohne Geräte und ändert Zusammenfassung und Kanäle', async () => {
    let p = (await admin.get(`/api/admin/users/${franziId}/notify`)).data;
    expect(p.devices).toEqual([]);
    expect(p.vapidKey).toBe('');
    expect(p.adminSet).toBe(null);
    let r = await admin.patch(`/api/admin/users/${franziId}/notify`, { opId: op(), expectedVersion: p.version, patch: { digest: 'weekly' } });
    expect(r.status).toBe(200);
    p = r.data;
    r = await admin.patch(`/api/admin/users/${franziId}/notify`, { opId: op(), expectedVersion: p.version, patch: { overrides: { comment: { email: 'off', push: false } } } });
    expect(r.status).toBe(200);
    expect(r.data.effective.comment).toMatchObject({ email: 'off', push: false });
    expect(r.data.adminSet).toMatchObject({ by: 'Ada Admin' });
    // veralteter Stand → Konflikt
    expect((await admin.patch(`/api/admin/users/${franziId}/notify`, { opId: op(), expectedVersion: p.version, patch: { digest: 'off' } })).status).toBe(409);
  });

  it('Person sieht Hinweis und eigene Geräte; eigenes Speichern entfernt den Hinweis', async () => {
    const mine = (await franzi.get('/api/me/notify')).data;
    expect(mine.digest).toBe('weekly');
    expect(mine.overrides.comment).toEqual({ email: 'off', push: false });
    expect(mine.adminSet).toMatchObject({ by: 'Ada Admin' });
    expect(mine.devices).toHaveLength(1);
    const r = await franzi.patch('/api/me/notify', { opId: op(), expectedVersion: mine.version, patch: { digest: 'daily' } });
    expect(r.status).toBe(200);
    expect(r.data.adminSet).toBe(null);
    expect(r.data.overrides.comment).toEqual({ email: 'off', push: false });
  });

  it('wirkt: abgeschaltete Sofortmail für Kommentare wird nicht verschickt', async () => {
    const { rulesFor } = await import('../src/modules/notifications/preferences.js');
    const { db } = await import('../src/platform/db/index.js');
    expect((await rulesFor(db, franziId)).comment.email).toBe('off');
  });
});
