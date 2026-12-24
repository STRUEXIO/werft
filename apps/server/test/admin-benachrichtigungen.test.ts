import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0219: Instance admins set a person's notifications under "Persons and Accesses." Instance admins only;
 * devices remain private; the person sees the notice and can change it himself (Note disappears).
 */
dbDescribe('Managing a person’s notifications', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, franzi: ReturnType<typeof client>, ben: ReturnType<typeof client>, franziId: string;
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); admin = client(app, setup.cookie);
    const f = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'franzi@werft.test'); franziId = f.id; franzi = client(app, f.cookie);
    ben = client(app, (await inviteNewUser(app, setup.cookie, setup.workspaceId, 'ben@werft.test')).cookie);
    await franzi.post('/api/me/push', { opId: op(), endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p256dh-schluessel', auth: 'auth-1' }, label: 'Franzis Handy' });
  });

  it('Only instance admins; unknown person → 404', async () => {
    expect((await ben.get(`/api/admin/users/${franziId}/notify`)).status).toBe(403);
    expect((await ben.patch(`/api/admin/users/${franziId}/notify`, { opId: op(), expectedVersion: 0, patch: { digest: 'off' } })).status).toBe(403);
    expect((await admin.get('/api/admin/users/gibt-es-nicht/notify')).status).toBe(404);
    expect((await admin.patch('/api/admin/users/gibt-es-nicht/notify', { opId: op(), expectedVersion: 0, patch: { digest: 'off' } })).status).toBe(404);
  });

  it('Admin sees settings without devices and changes resume and channels', async () => {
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
    // Outdated status of conflict
    expect((await admin.patch(`/api/admin/users/${franziId}/notify`, { opId: op(), expectedVersion: p.version, patch: { digest: 'off' } })).status).toBe(409);
  });

  it('Person sees notice and own devices; own storage removes the notice', async () => {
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

  it('works: disabled instant mail for comments is not sent', async () => {
    const { rulesFor } = await import('../src/modules/notifications/preferences.js');
    const { db } = await import('../src/platform/db/index.js');
    expect((await rulesFor(db, franziId)).comment.email).toBe('off');
  });
});
