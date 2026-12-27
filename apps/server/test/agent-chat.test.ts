import { createHash, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance, inviteNewUser } from './helpers.js';

dbDescribe('Project agent chat', () => {
  it('isolates conversations, requires runner opt-in and shares the daily budget', async () => {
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
      const { code, agentId } = (await admin.post(url, { opId: op(), action: 'pair', name: 'Writer', dailyLimit: 3 })).data;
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
      const ask = { opId: op(), text: 'Write a title', allowCodex: true, agentId };
      expect((await admin.get(chat)).data.agents).toEqual([]);
      expect((await other.get(thread)).status).toBe(404);
      await admin.post(project + '/members', { userId: member.id, opId: op() });
      await work('claim', { chat: true });
      expect((await admin.post(chat, { ...ask, allowCodex: false })).status).toBeGreaterThanOrEqual(400);
      expect((await admin.post(chat, ask)).status).toBe(200);
      expect((await admin.post(chat, ask)).status).toBe(200);
      expect((await admin.post(chat, { ...ask, opId: op() })).status).toBe(409);
      expect(await work('claim')).toEqual({ idle: true });
      const job = await work('claim', { chat: true });
      expect(job).toMatchObject({ question: ask.text, previous: [] });
      expect(await work('claim', { chat: true })).toEqual({ idle: true });
      await work('result', { chatId: job.chatId, text: 'Launch' });
      expect((await admin.get(thread)).data.messages).toMatchObject([{ answer: 'Launch' }]);
      expect((await other.get(thread)).data.messages).toEqual([]);
      expect((await other.post(chat, { ...ask, opId: op() })).status).toBe(200);
      const second = await work('claim', { chat: true });
      expect(second).toMatchObject({ previous: [] });
      await other.post(chat, { opId: op(), agentId, clear: true });
      expect(await work('result', { chatId: second.chatId, text: 'Late' })).toMatchObject({ cancelled: true });
      expect((await admin.post(chat, { ...ask, opId: op(), text: 'Shorten' })).status).toBe(200);
      const third = await work('claim', { chat: true });
      expect(third).toMatchObject({ previous: [{ question: ask.text, answer: 'Launch' }] });
      await work('fail', { chatId: third.chatId });
      expect((await admin.post(chat, { ...ask, opId: op() })).status).toBe(403);
      expect((await admin.get(url)).data.runs).toEqual([]);
      const endpoint = chat + '/task';
      const listId = (await admin.get(project + '/snapshot')).data.lists[0].id;
      const task = { opId: op(), agentId, messageId: job.chatId, title: 'Edited title', description: 'Public copy',
        listId, areaId: null, startOnAssign: false, ruleRevision: null, allowCodex: false };
      expect((await other.post(endpoint, task)).status).toBe(404);
      expect((await admin.post(endpoint, { ...task, opId: op(), areaId: crypto.randomUUID() })).status).toBe(409);
      const created = await admin.post(endpoint, task);
      expect(created.status).toBe(200);
      const { taskId } = created.data;
      expect((await admin.post(endpoint, task)).data.taskId).toBe(taskId);
      expect((await admin.post(endpoint, { ...task, opId: op() })).status).toBe(409);
      expect((await admin.get('/api/tasks/' + taskId)).data).toMatchObject({ title: task.title, description: task.description });
      expect((await admin.get('/api/tasks/' + taskId + '/agents')).data).toMatchObject({ assignment: { agentId }, runs: [] });
      expect((await admin.get(thread)).data.messages[0]).toMatchObject({ createdTask: true, taskId });
      expect((await admin.post(url, { opId: op(), action: 'profile', agentId, dailyLimit: 4, previousLimit: 3,
        role: 'Writer', icon: 'pen', leadOnly: false })).status).toBe(200);
      expect((await admin.post(chat, { ...ask, opId: op() })).status).toBe(200);
      const fourth = await work('claim', { chat: true });
      await work('result', { chatId: fourth.chatId, text: 'Example' });
      await admin.post(url, { opId: op(), action: 'assignmentRule', agentId, startOnAssign: true, ruleRevision: null });
      const ruleRevision = (await admin.get(thread)).data.agents[0].ruleRevision;
      const auto = { ...task, messageId: fourth.chatId, startOnAssign: true, ruleRevision };
      expect((await admin.post(endpoint, { ...auto, opId: op() })).status).toBe(403);
      expect((await admin.post(endpoint, { ...auto, allowCodex: true, opId: op() })).status).toBe(403);
      expect((await admin.get(project + '/tasks')).data.items).toHaveLength(1);
      await admin.post(url, { opId: op(), action: 'profile', agentId, dailyLimit: 5, previousLimit: 4,
        role: 'Writer', icon: 'pen', leadOnly: false });
      const automatic = await admin.post(endpoint, { ...auto, allowCodex: true, opId: op() });
      expect(automatic.status).toBe(200);
      expect((await admin.get(url)).data.runs).toMatchObject([{ automatic: true, taskId: automatic.data.taskId }]);
      await admin.post(url, { opId: op(), action: 'revoke', agentId });
      expect((await admin.get(thread)).status).toBe(404);
    } finally { config.agents = original; }
  });
});
