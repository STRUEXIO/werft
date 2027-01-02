import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance, signIn } from './helpers.js';

dbDescribe('Transactional access reconciliation', () => {
  it.skipIf(process.env.WERFT_TEST_RESTORE !== '1')('checks old and new sessions, transferred team members and file shares after a real restore', async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (!url.pathname.endsWith('_' + process.env.VITEST_POOL_ID)) throw new Error('Expected a disposable test worker database');
    const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port, PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.slice(1) };
    const tmp = mkdtempSync(join(tmpdir(), 'restore-test-'));
    try {
      await resetDatabase();
      const app = await makeApp();
      const admin = await setupInstance(app);
      const owner = client(app, admin.cookie);
      const ws = admin.workspaceId;
      const operator = (await owner.get('/api/me')).data.user.id;
      const left = await inviteNewUser(app, admin.cookie, ws, 'depart@example.test');
      const current = await inviteNewUser(app, admin.cookie, ws, 'stay@example.test');
      const projects: { id: string; task: string }[] = [];
      const team = randomUUID();
      const upload = (cookie: string, url: string) => app.request(url + '?opId=' + op(), {
        method: 'POST', headers: { cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': op() + ".txt", 'content-type': 'text/plain' }, body: 'QA',
      });
      for (const name of ['Direct', 'Team']) {
        const id = (await owner.post('/api/workspaces/' + ws + '/projects', { name, opId: op() })).data.id;
        const path = '/api/projects/' + id;
        const task = (await owner.post(path + '/tasks', { opId: op(), title: 'Searchable' })).data.id;
        projects.push({ id, task });
        if (name === 'Direct') {
          for (const user of [left, current]) expect((await owner.post(path + '/members', { userId: user.id, opId: op() })).status).toBe(201);
        } else {
          const userIds = [left.id, current.id];
          expect((await owner.put('/api/workspaces/' + ws + '/teams', { id: team, expectedVersion: 0, opId: op(), name, memberIds: userIds, projectIds: [id] })).status).toBe(200);
          expect((await owner.post(path + '/members/bulk', { teamId: team, userIds, role: 'member', opId: op() })).status).toBe(201);
        }
      }
      const root = '/api/projects/' + projects[0]!.id;
      const guests: { email: string; cookie: string; id: string }[] = [];
      for (const email of ['oldguest@example.test', 'guest@example.test']) {
        const invite = await owner.post(root + '/guests', { opId: op(), email, access: 'view', wholeProject: true });
        const accepted = await client(app).post('/api/invitations/' + invite.data.acceptUrl.split('/').pop() + '/accept', { name: 'Guest', password: 'geheim-1234' });
        const cookie = cookieFrom(accepted.res);
        const id = (await client(app, cookie).get('/api/me')).data.user.id;
        expect((await client(app, cookie).get(root + '/snapshot')).status).toBe(200);
        guests.push({ email, cookie, id });
      }
      const shares: { id: string; path: string }[] = [];
      for (const label of ['Before', 'After', 'Confirmed']) {
        const file = await (await upload(admin.cookie, root + "/files")).json();
        const r = await owner.post(root + '/shares', { opId: op(), targetId: file.file.id, kind: 'file', label });
        expect(r.status).toBe(201);
        shares.push({ id: r.data.id, path: '/api/s/' + r.data.url.split('/').pop() + '/download' });
      }
      const revoke = (i: number) => owner.del('/api/shares/' + shares[i]!.id, { opId: op() });
      expect((await revoke(0)).status).toBeLessThan(300);
      execFileSync('pg_dump', ['-Fc', '-f', tmp + '/backup'], { env });
      expect((await owner.del(root + '/members/' + guests[0]!.id, { opId: op() })).status).toBe(200);
      expect((await revoke(1)).status).toBeLessThan(300);
      for (const { id } of projects) expect((await owner.del('/api/projects/' + id + '/members/' + left.id, { opId: op() })).status).toBeLessThan(300);
      execFileSync('pg_restore', ['--clean', '--if-exists', '--no-owner', '-f', tmp + '/load', tmp + '/backup'], { env });
      const restore = (actor: string, script = '../../deploy/restore-access.sql') =>
        spawnSync('psql', ['-X', '-1', '-v', 'ON_ERROR_STOP=1', '-v', 'operator=' + actor,
          '-v', 'restore_file=' + tmp + '/load', '-f', script], { env, encoding: 'utf8' });
      const checkUnchanged = async () => {
        expect((await owner.get(root + '/snapshot')).status).toBe(200);
        expect((await client(app, guests[0]!.cookie).get(root + '/snapshot')).status).toBe(404);
        expect((await client(app, guests[1]!.cookie).get(root + '/snapshot')).status).toBe(200);
        expect((await app.request(shares[1]!.path)).ok).toBe(false);
        expect((await app.request(shares[2]!.path)).ok).toBe(true);
      };
      await checkUnchanged();
      // An ordinary member cannot authorize the restore.
      expect(restore(current.id).status).toBe(3);
      await checkUnchanged();
      // Force failure after loading the dump and reconciling access, before commit.
      writeFileSync(tmp + '/abort.sql', "\\i ../../deploy/restore-access.sql\nDO $$ BEGIN RAISE EXCEPTION 'rollback_probe'; END $$;\n");
      const aborted = restore(operator, tmp + '/abort.sql');
      expect(aborted.status).toBe(3);
      expect(aborted.stderr).toContain('rollback_probe');
      await checkUnchanged();
      const restored = restore(operator);
      expect(restored.status, restored.stderr).toBe(0);
      for (const [i, guest] of guests.entries()) {
        expect((await client(app, guest.cookie).get(root + '/snapshot')).status).toBe(401);
        const fresh = client(app, await signIn(app, guest.email));
        expect((await fresh.get(root + '/snapshot')).status).toBe(i ? 200 : 404);
      }
      for (const [i, share] of shares.entries()) expect((await app.request(share.path)).ok).toBe(i === 2);
      for (const { id, task } of projects) {
        const path = '/api/projects/' + id + '/snapshot';
        for (const old of [left.cookie, current.cookie]) expect((await client(app, old).get(path)).status).toBe(401);
        for (const [email, allowed] of [['depart@example.test', false], ['stay@example.test', true]] as const) {
          const cookie = await signIn(app, email);
          const user = client(app, cookie);
          expect((await user.get(path)).status).toBe(allowed ? 200 : 404);
          expect((await user.post('/api/tasks/' + task + '/comments', { opId: op(), body: 'Test' })).status).toBe(allowed ? 201 : 404);
          expect((await upload(cookie, '/api/tasks/' + task + '/attachments')).status).toBe(allowed ? 201 : 404);
          const search = await user.get('/api/search/full?project=' + id + '&q=Searchable');
          expect(search.status).toBe(allowed ? 200 : 404);
          if (allowed) expect(search.data.items.length).toBeGreaterThan(0);
        }
      }
      const csv = await app.request('/api/admin/audit/export', { headers: { cookie: await signIn(app, 'admin@werft.test') } });
      expect(await csv.text()).toMatch(/restore.member.removed.*admin@werft.test/);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }, 60000);
});

it.each(['', 'stale'])('rejects unconfirmed access state "%s" before invoking Compose', (state) => {
  const result = spawnSync('sh', ['../../deploy/werft-restore.sh', 'zurueck', '20270102-000000', '--ja'], {
    env: { PATH: process.env.PATH, COMPOSE: 'echo', WERFT_RESTORE_OPERATOR: randomUUID(), WERFT_RESTORE_ACCESS: state },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('WERFT_RESTORE_ACCESS=current');
  expect(result.stdout).toBe('');
});
