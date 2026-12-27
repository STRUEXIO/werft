import { createHash, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance, inviteNewUser } from './helpers.js';

dbDescribe('Group agent questions', () => {
  it('shares only an explicit question and rejects changed audiences or messages', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const original = config.agents;
    config.agents = true;
    try {
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const member = await inviteNewUser(app, cookie, workspaceId, 'member@werft.test');
      const other = client(app, member.cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Chat' })).data.id;
      const project = '/api/projects/' + pid;
      const url = project + '/agents';
      const chat = url + '/chat';
      await admin.post(url, { action: 'enable', opId: op() });
      const { code, agentId } = (await admin.post(url, { opId: op(), action: 'pair', name: 'Writer', dailyLimit: 5 })).data;
      const key = randomBytes(32).toString('hex');
      await client(app).post('/api/agents/v1/redeem', { device: 'Werft Codex', code, credential: createHash('sha256').update(key).digest('hex') });
      await admin.post(url, { opId: op(), action: 'confirm', agentId });
      async function work(action: string, fields: object = {}) {
        const response = await app.request('/api/agents/v1/work', {
          method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: JSON.stringify({ opId: op(), action, ...fields }),
        });
        expect(response.status).toBe(200);
        return response.json() as Promise<{ chatId: string }>;
      }
      const thread = chat + '?agentId=' + agentId;
      const outsider = await inviteNewUser(app, cookie, workspaceId, 'outside@werft.test');
      const group = '/api/messenger/' + crypto.randomUUID();
      const cid = group.split('/').pop()!;
      expect((await admin.post('/api/messenger', { opId: op(), id: cid, workspaceId, kind: 'group', name: 'Team', userIds: [member.id] })).status).toBe(201);
      const dir = group + '/agents', messages = group + '/messages';
      const ask = () => ({ opId: op(), id: crypto.randomUUID(), body: 'Group question', agent: { id: agentId, groupVersion: 1, allowCodex: true } });
      await work('claim', { chat: true });
      expect((await admin.get(dir)).data).toEqual([]);
      expect((await admin.post(messages, ask())).status).toBe(403);
      await admin.post(project + '/members', { userId: member.id, opId: op() });
      expect((await admin.get(dir)).data).toMatchObject([{ id: agentId, online: true }]);
      expect((await client(app, outsider.cookie).get(dir)).status).toBe(404);
      expect((await admin.post(messages, { ...ask(), body: '@AI hello' })).status).toBe(403);
      expect((await admin.post(messages, { ...ask(), attachmentIds: [crypto.randomUUID()] })).status).toBe(403);
      await admin.post(chat, { opId: op(), text: 'Private question', allowCodex: true, agentId });
      const privateJob = await work('claim', { chat: true });
      await work('result', { chatId: privateJob.chatId, text: 'Private answer' });
      await other.post(messages, { opId: op(), id: crypto.randomUUID(), body: 'Unrelated group text' });
      expect(await work('claim', { chat: true })).toEqual({ idle: true });
      const first = ask();
      expect((await admin.post(messages, first)).status).toBe(201);
      expect((await admin.post(messages, first)).status).toBe(201);
      expect((await other.post(messages, ask())).status).toBe(409);
      const job = await work('claim', { chat: true });
      expect(job).toEqual({ name: 'Writer', role: '', question: first.body, previous: [], chatId: expect.any(String) });
      await work('result', { chatId: job.chatId, text: 'Group answer' });
      await work('result', { chatId: job.chatId, text: 'Duplicate' });
      const items = (await other.get(messages)).data.items;
      expect(items).toHaveLength(3);
      expect(items[2]).toMatchObject({ agentName: 'Writer', body: 'Group answer', replyTo: { id: first.id } });
      expect(JSON.stringify(items)).not.toContain('Private');
      expect((await admin.get(thread)).data.messages).toHaveLength(1);
      const edited = ask();
      await admin.post(messages, edited);
      await admin.patch(messages + '/' + edited.id, { opId: op(), expectedVersion: 1, body: 'Edited question' });
      expect(await work('claim', { chat: true })).toEqual({ idle: true });
      const next = ask();
      expect((await other.post(messages, next)).status).toBe(201);
      const changed = await work('claim', { chat: true });
      expect((await admin.patch(group, { opId: op(), expectedVersion: 1, patch: { userIds: [member.id, outsider.id] } })).status).toBe(200);
      expect(await work('result', { chatId: changed.chatId, text: 'Too late' })).toMatchObject({ cancelled: true });
      expect((await admin.get(dir)).data).toEqual([]);
      expect(JSON.stringify((await admin.get(messages)).data)).not.toContain('Too late');
      expect((await admin.get(thread)).data.agents[0].remaining).toBe(1);
    } finally { config.agents = original; }
  });
});
