import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
dbDescribe('Profile pictures in the project', () => {
  let api: ReturnType<typeof client>, outsider: ReturnType<typeof client>, anonymous: ReturnType<typeof client>, pid: string, uid: string;
  beforeAll(async () => {
    await resetDatabase(); const app = await makeApp(); const admin = await setupInstance(app);
    api = client(app, admin.cookie); anonymous = client(app);
    outsider = client(app, (await inviteNewUser(app, admin.cookie, admin.workspaceId, 'outside-avatar@werft.test')).cookie);
    uid = (await api.get('/api/me')).data.user.id;
    pid = (await api.post(`/api/workspaces/${admin.workspaceId}/projects`, { opId: op(), name: 'Fotos' })).data.id;
  });
  it('Provides small image addresses, protects image data and updates Remove/Replace', async () => {
    const me = (await api.get('/api/me')).data.user;
    expect((await api.put('/api/me/profile', { opId: op(), expectedVersion: me.updatedAt, name: me.name, image: photo })).status).toBe(200);
    const members = (await api.get(`/api/projects/${pid}/snapshot`)).data.members;
    const url = members.find((m: {userId: string}) => m.userId === uid).image;
    expect(url).toMatch(new RegExp(`^/api/projects/${pid}/members/${uid}/avatar\\?v=`));
    expect(JSON.stringify(members)).not.toContain('base64');
    const image = await api.get(url);
    expect(image.status).toBe(200);
    expect(image.res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.res.arrayBuffer()).toString('base64')).toBe(photo.split(',')[1]);
    expect((await outsider.get(url)).status).toBe(404);
    expect((await anonymous.get(url)).status).toBe(401);
    const current = (await api.get('/api/me')).data.user;
    await api.put('/api/me/profile', { opId: op(), expectedVersion: current.updatedAt, name: current.name, image: null });
    expect((await api.get(`/api/projects/${pid}/snapshot`)).data.members.find((m: {userId: string}) => m.userId === uid).image).toBeNull();
    expect((await api.get(url)).status).toBe(404);
  });
});
