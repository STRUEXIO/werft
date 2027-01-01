import { expect, it, vi } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Concurrent project snapshots', () => {
  it('shares reads only for unrestricted members and rechecks revocation before delivery', async () => {
    await resetDatabase();
    const app = await makeApp();
    const owner = await setupInstance(app);
    const lead = client(app, owner.cookie);
    const members = await Promise.all(['one', 'two', 'three'].map(name =>
      inviteNewUser(app, owner.cookie, owner.workspaceId, name + '@werft.test')));
    const pid = (await lead.post(`/api/workspaces/${owner.workspaceId}/projects`, { opId: op(), name: 'Parallel' })).data.id;
    const path = '/api/projects/' + pid;
    for (const { id } of members) {
      await lead.post(path + '/members', { opId: op(), userId: id });
    }
    const { projectSnapshot } = await import('../src/modules/projects/snapshot.js');
    const { requestContext } = await import('../src/platform/request.js');
    const service = await import('../src/modules/projects/service.js');
    const read = service.readSnapshot;
    const load = (index: number) => projectSnapshot({
      id: members[index]!.id, email: index + '@werft.test', name: 'Member', isInstanceAdmin: false,
    }, pid);
    const spy = vi.spyOn(service, 'readSnapshot');
    try {
      const [a, b, denied] = await Promise.allSettled([
        load(0), load(1),
        requestContext.run({ method: 'GET', path: path + '/snapshot', via: 'caldav' }, () => load(0)),
      ]);
      expect(a.status).toBe('fulfilled');
      expect(b).toEqual(a);
      expect(denied).toMatchObject({ status: 'rejected', reason: { status: 404 } });
      expect(spy).toHaveBeenCalledTimes(1);

      const user = (await lead.get('/api/me')).data.user;
      const [preview, normal, member] = await Promise.all([
        requestContext.run({ method: 'GET', path: path + '/snapshot', viewAs: '~scope:view:1:' },
          () => projectSnapshot(user, pid)),
        projectSnapshot(user, pid),
        load(1),
      ]);
      expect(preview.project.role).toBe('guest');
      expect(preview.members.every(person => person.email === '')).toBe(true);
      expect(normal.project.role).toBe('lead');
      expect(member.project.role).toBe('member');
      expect(member.members.some(person => person.email !== '')).toBe(true);

      spy.mockImplementationOnce(async (...args) => {
        const data = await read(...args);
        await lead.del(path + '/members/' + members[2]!.id, { opId: op() });
        return data;
      });
      const [retained, revoked] = await Promise.allSettled([load(0), load(2)]);
      expect(retained.status).toBe('fulfilled');
      expect(revoked).toMatchObject({ status: 'rejected', reason: { status: 404 } });

      const area = await client(app, members[0]!.cookie).post(path + '/areas', { opId: op(), name: 'Private', private: true });
      expect(area.status).toBe(201);
      const [mine, theirs] = await Promise.all([load(0), load(1)]);
      expect(mine.areas.some(row => row.id === area.data.id)).toBe(true);
      expect(theirs.areas.some(row => row.id === area.data.id)).toBe(false);
      expect(mine.cursor).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });
});
