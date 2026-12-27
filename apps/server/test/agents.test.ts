import { createHash, randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance, inviteNewUser } from './helpers.js';

dbDescribe('Agent pilot', () => {
  it('omits agent discovery and rejects starts and chats when the instance flag is off', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const original = config.agents;
    config.agents = false;
    try {
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Plain project' })).data.id;
      const url = '/api/projects/' + pid + '/agents';
      const me = await admin.get('/api/me');
      expect(me.status).toBe(200);
      expect(me.data).not.toHaveProperty('agents');
      expect((await admin.get(url)).data).toBeNull();
      expect((await admin.post(url, { opId: op(), action: 'enable' })).status).toBe(404);
      expect((await admin.get(url + '/chat')).status).toBe(404);
      expect((await admin.get('/api/messenger/' + crypto.randomUUID() + '/agents')).status).toBe(404);
    } finally {
      config.agents = original;
    }
  });

  it('requires confirmation, serializes claims and publishes one reviewed result', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const original = config.agents;
    config.agents = false;
    try {
      const disabled = await makeApp();
      expect((await client(disabled).post('/api/agents/v1/redeem', {})).status).toBe(404);
      config.agents = true;
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Runner project' })).data.id;
      const task = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Prepare a draft' })).data;
      const url = '/api/tasks/' + task.id + '/agents';
      const action = (action: string, data: object = {}) => admin.post(url, { opId: op(), action, ...data });
      const stranger = await inviteNewUser(app, cookie, workspaceId, 'outside@werft.test');
      expect((await client(app, stranger.cookie).get(url)).status).toBe(404);
      expect((await action('enable')).status).toBe(200);
      const { code } = (await action('pair', { name: 'Writer' })).data;
      const key = randomBytes(32).toString('hex');
      const redeem = () =>
        client(app).post('/api/agents/v1/redeem', { device: 'Test', code, credential: createHash('sha256').update(key).digest('hex') });
      expect((await redeem()).status).toBe(200);
      expect((await redeem()).status).toBe(404);
      const work = async (action: string, data: object = {}) => {
        const res = await app.request('/api/agents/v1/work', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: JSON.stringify({ opId: op(), action, ...data }),
        });
        return { status: res.status, ...((await res.json()) as { runId?: string; attempt?: number; pending?: boolean; idle?: boolean }) };
      };
      expect((await work('claim')).pending).toBe(true);
      const agentId = (await admin.get(url)).data.agents[0].id;
      expect((await action('confirm', { agentId })).status).toBe(200);
      const team = '/api/projects/' + pid + '/agents';
      const other = client(app, stranger.cookie);
      expect((await other.get(team)).status).toBe(404);
      const profile = { opId: op(), action: 'profile', agentId, role: 'Copy editor', icon: 'pen', leadOnly: true };
      expect((await admin.post(team, profile)).status).toBe(200);
      await admin.post('/api/projects/' + pid + '/members', { opId: op(), userId: stranger.id });
      expect((await other.get(team + '/usage')).status).toBe(403);
      const overview = (await other.get(team)).data;
      expect(overview.agents[0]).toMatchObject({ role: 'Copy editor', icon: 'pen', canStart: false, fingerprint: null });
      expect((await other.post(team + '/test', { opId: op(), target: '0'.repeat(64) })).status).toBe(403);
      expect((await other.post(team, { ...profile, opId: op() })).status).toBe(403);
      expect((await other.post(url, { opId: op(), action: 'start', agentId, version: task.version })).status).toBe(403);
      expect((await admin.post(team, { opId: op(), action: 'start', agentId, version: task.version })).status).toBe(404);
      const assign = { opId: op(), action: 'assign', agentId, version: task.version, assignmentRevision: null };
      expect((await other.post(url, assign)).status).toBe(403);
      expect((await admin.post(url, assign)).status).toBe(200);
      expect((await admin.post(url, assign)).status).toBe(200);
      expect((await work('claim')).idle).toBe(true);
      const assigned = (await admin.get(url)).data.assignment;
      expect(assigned.agentId).toBe(agentId);
      expect((await admin.post(url, { ...assign, opId: op() })).status).toBe(409);
      const clear = () => action('unassign', { agentId, version: task.version, assignmentRevision: assigned.revision });
      const start = () => action('start', { agentId, version: task.version });
      expect((await start()).status).toBe(200);
      expect((await start()).status).toBe(409);
      expect((await clear()).status).toBe(409);
      await admin.post(team, { ...profile, opId: op(), leadOnly: false });
      await admin.post(team, { ...profile, opId: op() });
      expect((await admin.get(team)).data.runs[0]).toMatchObject({ taskId: task.id, title: 'Prepare a draft', state: 'queued' });
      const claims = await Promise.all([work('claim'), work('claim')]);
      expect(claims.filter((x) => x.idle)).toHaveLength(1);
      const runId = claims.find((x) => x.runId)?.runId;
      expect((await work('question', { runId, attempt: 1, text: 'Audience?' })).status).toBe(200);
      expect((await action('answer', { runId, answer: 'Team' })).status).toBe(200);
      expect((await work('claim')).attempt).toBe(2);
      expect((await work('result', { runId, attempt: 1, text: 'Stale' })).status).toBe(409);
      const result = { runId, attempt: 2, text: 'Draft', opId: op() };
      expect((await work('result', result)).status).toBe(200);
      expect((await work('result', result)).status).toBe(200);
      expect((await other.get('/api/tasks/' + task.id + '/comments')).data.items).toEqual([]);
      expect((await other.get(url)).data.runs).toEqual([]);
      const reviewUrl = url + '/reviews/' + runId;
      const reviews = (await admin.get(team)).data.reviews;
      expect(reviews).toMatchObject([{ id: runId, taskId: task.id, title: task.title, name: 'Writer', mine: true, stale: false }]);
      expect(reviews[0]).not.toHaveProperty('body');
      expect((await other.get(team)).data.reviews).toEqual([]);
      expect((await other.get(reviewUrl)).status).toBe(404);
      expect((await other.post(url, { action: 'accept', opId: op(), runId })).status).toBe(403);
      expect((await admin.get(reviewUrl)).data).toEqual({
        body: 'Writer · Mock\nDraft', agentId, version: task.version, assignmentRevision: assigned.revision,
      });
      const { db, schema } = await import('../src/platform/db/index.js');
      const { eq } = await import('drizzle-orm');
      const taskUrl = '/api/tasks/' + task.id;
      const counts = async () => (await other.get(taskUrl)).data;
      expect(await counts()).toMatchObject({ commentCount: 0, attachmentCount: 0 });
      const events = () => db.select().from(schema.event).where(eq(schema.event.taskId, task.id));
      expect((await events()).some(e => ['comment.changed', 'attachment.changed'].includes(e.type))).toBe(false);

      // Reconstruct a pre-upgrade review and replay only the data migration.
      const { sql } = await import('../src/platform/db/index.js');
      const { readFile } = await import('node:fs/promises');
      const migration = await readFile(new URL('../drizzle/0205_private_agent_drafts.sql', import.meta.url), 'utf8');
      const fileId = crypto.randomUUID();
      const [legacy] = await db.select().from(schema.agentRun).where(eq(schema.agentRun.id, runId!));
      const scope = { workspaceId, projectId: pid, taskId: task.id };
      await db.insert(schema.comment).values({ ...scope, id: legacy!.commentId!, body: legacy!.privateBody!, bot: 'assistant' });
      await db.insert(schema.attachment).values({ ...scope, id: fileId, name: 'werft-agent-' + runId + '.md',
        mime: 'text/markdown', size: 20, storageKey: workspaceId + '/' + fileId, sha256: legacy!.digest! });
      await db.update(schema.agentRun).set({ privateBody: null, attachmentId: fileId }).where(eq(schema.agentRun.id, runId!));
      await db.insert(schema.event).values({ workspaceId, scopeType: 'project', scopeId: pid, taskId: task.id,
        entityId: legacy!.commentId, type: 'comment.changed', payload: { body: legacy!.privateBody } });
      await sql.begin(async tx => {
        for (const statement of migration.split('--> statement-breakpoint').slice(1)) await tx.unsafe(statement);
      });
      expect(await counts()).toMatchObject({ commentCount: 0, attachmentCount: 0 });
      expect((await other.get(taskUrl + '/attachments')).data.items).toEqual([]);
      expect((await other.get('/api/attachments/' + fileId)).status).toBe(404);
      expect(JSON.stringify(await events())).not.toContain('Writer · Mock');
      expect(JSON.stringify((await other.get('/api/search?q=Writer')).data)).not.toContain('Writer · Mock');
      const exported = await admin.get('/api/projects/' + pid + '/export.json');
      expect(exported.status).toBe(200);
      expect(JSON.stringify(exported.data)).not.toContain('Writer · Mock');
      expect((await admin.get(reviewUrl)).data.body).toBe(legacy!.privateBody);
      const visitor = await inviteNewUser(app, cookie, workspaceId, 'visitor@werft.test');
      await admin.post('/api/projects/' + pid + '/members', { opId: op(), userId: visitor.id });
      await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'view', guestWhole: true })
        .where(eq(schema.projectMember.userId, visitor.id));
      const guest = client(app, visitor.cookie);
      expect((await guest.get(taskUrl + '/comments')).data.items).toEqual([]);
      expect((await guest.get('/api/attachments/' + fileId)).status).toBe(404);
      expect((await guest.get(reviewUrl)).status).not.toBe(200);
      const taskRow = eq(schema.task.id, task.id);
      await db.update(schema.task).set({ version: task.version + 1 }).where(taskRow);
      expect((await admin.get(team)).data.reviews[0].stale).toBe(true);
      expect((await admin.get(reviewUrl)).status).toBe(409);
      expect((await action('accept', { runId })).status).toBe(409);
      await db.update(schema.task).set({ version: task.version, archivedAt: new Date() }).where(taskRow);
      expect((await admin.get(team)).data.reviews).toEqual([]);
      expect((await admin.get(url + '/history/' + runId)).status).toBe(404);
      await db.update(schema.task).set({ archivedAt: null }).where(taskRow);
      const artifact = eq(schema.attachment.taskId, task.id);
      const draft = eq(schema.agentRun.id, runId!);
      await db.update(schema.agentRun).set({ privateBody: 'changed' }).where(draft);
      expect((await admin.get(reviewUrl)).status).toBe(409);
      expect((await action('accept', { runId })).status).toBe(409);
      await db.update(schema.agentRun).set({ privateBody: 'Writer · Mock\nDraft' }).where(draft);
      const notices = async (viewer: typeof admin) => {
        const { items } = (await viewer.get('/api/notifications')).data;
        return items.filter((n: { kind: string }) => n.kind.startsWith('agent_'));
      };
      expect(await notices(admin)).toMatchObject([
        { taskId: task.id, title: task.title, excerpt: 'Writer', kind: 'agent_review', readAt: null },
      ]);
      expect(await notices(other)).toEqual([]);
      const prefs = (await admin.get('/api/me/notify')).data;
      for (const kind of ['agent_review', 'agent_failed']) {
        expect(prefs.effective[kind]).toEqual({ inbox: true, email: 'off', push: false });
      }
      expect((await admin.patch('/api/me/notify', {
        opId: op(), expectedVersion: prefs.version, patch: { overrides: { agent_review: { inbox: false } } },
      })).status).toBe(200);
      const doc = { runId, documentTitle: 'Editorial draft', documentArea: null };
      const projectUrl = '/api/projects/' + pid;
      const project = (await admin.get(projectUrl)).data;
      expect((await admin.patch(projectUrl, {
        opId: op(), expectedVersion: project.version, patch: { tools: ['docs'] },
      })).status).toBe(200);
      expect((await action('document', doc)).status).toBe(409);
      const acceptance = { runId, opId: op() };
      expect((await action('accept', acceptance)).status).toBe(200);
      expect((await action('accept', acceptance)).status).toBe(200);
      expect(await counts()).toMatchObject({ commentCount: 1, attachmentCount: 1 });
      expect((await other.get(taskUrl + '/comments')).data.items[0].agentName).toBe('Writer');
      expect((await admin.get(url)).data.runs[0].state).toBe('accepted');
      expect((await other.post(url, { action: 'document', opId: op(), ...doc })).status).toBe(404);
      expect((await action('document', { ...doc, documentArea: crypto.randomUUID() })).status).toBe(409);
      await db.update(schema.attachment).set({ deletedAt: new Date() }).where(artifact);
      expect((await action('document', doc)).status).toBe(409);
      await db.update(schema.attachment).set({ deletedAt: null }).where(artifact);
      const saves = await Promise.all([action('document', doc), action('document', doc)]);
      expect(saves.map(x => x.status)).toEqual([200, 200]);
      const { pageId } = (await admin.get(url)).data.runs[0].document;
      expect((await admin.get(projectUrl + '/pages')).data.items).toMatchObject([{ id: pageId, title: doc.documentTitle }]);
      expect(await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, pageId))).toMatchObject([{ text: 'Draft' }]);
      expect(await db.select().from(schema.contentLink).where(eq(schema.contentLink.projectId, pid))).toHaveLength(1);
      await db.update(schema.docPage).set({ archivedAt: new Date() }).where(eq(schema.docPage.id, pageId));
      expect((await admin.get(url)).data.runs[0].document).toMatchObject({ created: true, pageId: null });

      expect((await admin.get(team)).data.reviews).toEqual([]);
      expect((await admin.get(reviewUrl)).status).toBe(404);
      expect((await admin.get(url)).data.assignment).toEqual(assigned);
      expect((await clear()).status).toBe(200);
      expect((await admin.get(url)).data.assignment).toBeNull();
      expect((await admin.post(url, { ...assign, opId: op() })).status).toBe(200);
      expect(await db.select().from(schema.comment).where(eq(schema.comment.taskId, task.id))).toHaveLength(1);
      expect(await db.select().from(schema.attachment).where(eq(schema.attachment.taskId, task.id))).toHaveLength(1);
      expect((await start()).status).toBe(200);
      const next = await work('claim');
      expect((await work('renew', { runId: next.runId, attempt: 1 })).status).toBe(200);
      await db
        .update(schema.agentRun)
        .set({ lease: new Date(0) })
        .where(eq(schema.agentRun.id, next.runId!));
      expect((await work('claim')).attempt).toBe(2);
      expect((await work('result', { runId: next.runId, attempt: 1, text: 'Expired' })).status).toBe(409);
      expect((await action('cancel', { runId: next.runId })).status).toBe(200);
      expect((await work('result', { runId: next.runId, attempt: 2, text: 'Late' })).status).toBe(409);
      const comment = (body: string) => admin.post('/api/tasks/' + task.id + '/comments', { opId: op(), body });
      await comment('@Writers shorten this');
      expect((await admin.get(url)).data.mention).toBeNull();
      await comment('@writer: shorten this');
      const panel = (await admin.get(url)).data;
      expect(panel.mention).toMatchObject({ instruction: 'shorten this', draftId: expect.any(String) });
      expect((await work('claim')).idle).toBe(true);
      const { id, version, draftId } = panel.mention;
      const followUp = () => action('start', { agentId, version: task.version, assignmentRevision: panel.assignment.revision, mention: { id, version, draftId } });
      expect((await followUp()).status).toBe(200);
      const revision = await work('claim');
      expect(revision).toMatchObject({ instruction: 'shorten this', previousDraft: 'Writer · Mock\nDraft' });
      await action('cancel', { runId: revision.runId });
      expect((await followUp()).status).toBe(409);
      await comment('@Writer revise again');
      const latest = (await admin.get(url)).data.mention;
      expect((await action('start', { agentId, version: task.version, assignmentRevision: panel.assignment.revision,
        mention: { id: latest.id, version: latest.version, draftId } })).status).toBe(200);
      await db.update(schema.comment).set({ version: latest.version + 1 }).where(eq(schema.comment.id, latest.id));
      expect(await work('claim')).toMatchObject({ cancelled: true });
      expect((await action('revoke', { agentId })).status).toBe(200);
      expect((await work('claim')).status).toBe(403);
      expect((await admin.get(url)).data.assignment).toBeNull();
      // A paid attempt must never be automatically replayed after a lost lease.
      const codexCode = (await action('pair', { name: 'Text pilot' })).data.code;
      const credential = createHash('sha256').update(key).digest('hex');
      expect((await client(app).post('/api/agents/v1/redeem', { device: 'Werft Codex', code: codexCode, credential })).status).toBe(200);
      const codexId = (await admin.get(url)).data.agents[0].id;
      await action('confirm', { agentId: codexId });
      const request = { agentId: codexId, version: task.version };
      expect((await action('start', request)).status).toBe(403);
      expect((await action('assignmentRule', {agentId:codexId,startOnAssign:true,ruleRevision:null})).status).toBe(200);
      const ruleRevision = (await admin.get(url)).data.agents[0].ruleRevision;
      const automatic = { ...request, assignmentRevision:null, ruleRevision, startOnAssign:true };
      expect((await action('assign', automatic)).status).toBe(403);
      await setAi(workspaceId, false);
      expect((await action('start', { ...request, allowCodex: true })).status).toBe(403);
      expect((await action('assign', {...automatic,allowCodex:true})).status).toBe(403);
      await setAi(workspaceId, true);
      expect((await action('assign', {...automatic,allowCodex:true})).status).toBe(200);
      const first = (await admin.get(url)).data.runs[0];
      expect(first.automatic).toBe(true);
      await setAi(workspaceId, false);
      expect(await work('claim')).toEqual({ status: 200, idle: true });
      await setAi(workspaceId, true);
      const muted = await work('claim');
      expect(muted.runId).toBe(first.id);
      expect((await work('result', { runId: first.id, attempt: 1, text: 'Muted draft' })).status).toBe(200);
      expect(await notices(admin)).toHaveLength(1);
      const assignmentRevision = (await admin.get(url)).data.assignment.revision;
      let currentId = first.id;
      for (const feedback of ['Shorten', 'Add dates']) {
        expect((await action('start', { ...request, allowCodex: true, assignmentRevision,
          revision: { runId: currentId, feedback, requireReview: true } })).status).toBe(200);
        currentId = (await work('claim')).runId;
        expect((await work('result', { runId: currentId, attempt: 1, text: feedback + ' applied' })).status).toBe(200);
      }
      const historyUrl = url + '/history/' + currentId;
      expect((await other.get(historyUrl)).status).toBe(404);
      const history = (await admin.get(historyUrl)).data;
      expect(history.incomplete).toBe(false);
      expect(history.versions).toMatchObject([
        { state: 'review', feedback: 'Add dates', body: 'Text pilot · Codex\nAdd dates applied' },
        { state: 'rejected', feedback: 'Shorten', body: 'Text pilot · Codex\nShorten applied' },
        { state: 'rejected', feedback: null, body: 'Text pilot · Codex\nMuted draft' },
      ]);
      expect((await action('reject', { runId: currentId })).status).toBe(200);
      expect((await admin.get(historyUrl)).data.versions[0].state).toBe('rejected');
      expect((await admin.get(url + '/history/' + first.id)).data.versions).toHaveLength(1);
      expect((await action('assignmentRule',{agentId:codexId,startOnAssign:false,ruleRevision})).status).toBe(200);
      expect((await work('claim')).idle).toBe(true);
      const schedule = { ...request, allowCodex: true, assignmentRevision, dailyAt: '08:30' };
      await setAi(workspaceId, false);
      expect((await action('schedule', schedule)).status).toBe(403);
      await setAi(workspaceId, true);
      expect((await action('schedule', schedule)).status).toBe(200);
      await db.update(schema.taskAgent).set({ nextStart: new Date(Date.now() - 1000) }).where(eq(schema.taskAgent.taskId, task.id));
      await setAi(workspaceId, false);
      const { sweepAgentSchedules } = await import('../src/modules/agents/schedules.js');
      await sweepAgentSchedules();
      const skipped = (await admin.get(url)).data;
      expect(skipped.assignment.skipped).toBe(true);
      expect(skipped.runs[0].state).toBe('rejected');
      await setAi(workspaceId, true);
      for (const lost of [true, false]) {
        expect((await action('start', { ...request, allowCodex: true })).status).toBe(200);
        const job = await work('claim');
        expect(job.attempt).toBe(1);
        if (lost) {
          await db
            .update(schema.agentRun)
            .set({ lease: new Date(0) })
            .where(eq(schema.agentRun.id, job.runId!));
          expect((await work('claim')).runId).toBeUndefined();
        } else {
          expect((await work('fail', { runId: job.runId, attempt: 1 })).status).toBe(200);
        }
        expect((await admin.get(url)).data.runs[0].state).toBe('failed');
        expect((await work('claim')).idle).toBe(true);
      }
      const inbox = await notices(admin);
      expect(inbox.filter((n: { kind: string }) => n.kind === 'agent_failed')).toMatchObject([
        { taskId: task.id, excerpt: 'Text pilot' },
        { taskId: task.id, excerpt: 'Text pilot' },
      ]);
      expect(inbox).toHaveLength(3);
      expect(await notices(other)).toEqual([]);
      await action('disable');
      expect((await admin.get(url)).data.enabled).toBe(false);
    } finally {
      config.agents = original;
    }
  });

  it.each(['openai', 'anthropic'] as const)('runs a scoped %s draft once and rejects changed destinations', async (kind) => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const { applyAi } = await import('../src/modules/ai/client.js');
    const { runOneJob } = await import('../src/platform/jobs.js');
    const original = config.agents;
    const oldLimit = config.agentDailyLimit;
    config.agentDailyLimit = 9;
    config.agents = true;
    const baseUrl = 'https://draft.test';
    const connection = { kind, baseUrl, model: 'fixture', keySealed: null };
    try {
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Drafts' })).data.id;
      const task = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Three fictional updates' })).data;
      const url = '/api/tasks/' + task.id + '/agents';
      const action = (action: string, data: object = {}) => admin.post(url, { opId: op(), action, ...data });
      await action('enable');
      applyAi(connection);
      const { target } = (await admin.get(url)).data.provider;
      expect((await action('createApi', { target, name: 'Editor', instructions: 'Use three bullets' })).status).toBe(200);
      const agentId = (await admin.get(url)).data.agents[0].id;
      const start = () => action('start', { agentId, version: task.version, target });
      applyAi({ ...connection, model: 'other' });
      expect((await start()).status).toBe(403);
      applyAi(connection);
      const send = vi.fn(async (_url: unknown, _opts?: RequestInit) =>
        Response.json(kind === 'anthropic' ? { usage: { input_tokens: 123, output_tokens: 45 }, content: [{ type: 'text', text: 'Done' }] } : { usage: { prompt_tokens: 123, completion_tokens: 45 }, choices: [{ message: { content: 'Done' } }] })
      );
      vi.stubGlobal('fetch', send);
      const endpoint = '/api/projects/' + pid + '/agents/test';
      const probe = { opId: op(), target };
      expect((await admin.post(endpoint, { ...probe, target: '0'.repeat(64) })).status).toBe(403);
      expect((await admin.post(endpoint, probe)).data).toEqual({ connected: true });
      expect((await admin.post(endpoint, probe)).status).toBe(409);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[1]?.body).toContain('Connection test');
      expect(send.mock.calls[0]?.[1]?.body).not.toContain('Three fictional updates');
      send.mockRejectedValueOnce(new Error('private upstream diagnostic'));
      expect((await admin.post(endpoint, { ...probe, opId: op() })).data).toEqual({ connected: false });
      send.mockClear();
      expect((await start()).status).toBe(200);
      for (let i = 0; i < 20 && (await runOneJob()); i++) {}
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0]).toBe(baseUrl + (kind === 'anthropic' ? '/v1/messages' : '/chat/completions'));
      expect(send.mock.calls[0]?.[1]?.body).toContain('Use three bullets');
      const run = (await admin.get(url)).data.runs[0];
      expect(run.state).toBe('review');
      const preview = (await admin.get(url + '/reviews/' + run.id)).data;
      expect(preview).toMatchObject({ agentId, assignmentRevision: null, version: task.version });
      expect(preview).not.toHaveProperty('previousBody');
      const revise: import('@werft/contracts').AgentAction = { action: 'start', opId: op(), agentId: preview.agentId, version: preview.version, target,
        assignmentRevision: preview.assignmentRevision,
        revision: { runId: run.id, feedback: 'Use simpler language', requireReview: true } };
      expect((await admin.post(url, { ...revise, assignmentRevision: crypto.randomUUID(), opId: op() })).status).toBe(409);
      expect((await admin.post(url, { ...revise, revision: { ...revise.revision, feedback: '  ' }, opId: op() })).status).toBe(400);
      expect((await admin.post(url, { ...revise, target: '0'.repeat(64) })).status).toBe(403);
      expect((await admin.get(url)).data.runs[0].state).toBe('review');
      if (kind === 'anthropic') {
        await action('reject', { runId: run.id });
        expect((await admin.post(url, { ...revise, opId: op() })).status).toBe(409);
        // Task details also support explicitly revising a previously rejected run.
        delete revise.revision!.requireReview;
      }
      send.mockResolvedValueOnce(Response.json(kind === 'anthropic'
        ? { usage: { input_tokens: 123, output_tokens: 45 }, content: [{ type: 'text', text: 'Simpler draft' }] }
        : { usage: { prompt_tokens: 123, completion_tokens: 45 }, choices: [{ message: { content: 'Simpler draft' } }] }));
      expect((await admin.post(url, revise)).status).toBe(200);
      expect((await admin.post(url, revise)).status).toBe(200);
      expect((await admin.post(url, { ...revise, opId: op() })).status).toBe(409);
      for (let i = 0; i < 20 && (await runOneJob()); i++) {}
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]?.[1]?.body).toContain('Use simpler language');
      expect(send.mock.calls[1]?.[1]?.body).toContain('Editor · API');
      const history = (await admin.get(url)).data.runs;
      expect(history[0]).toMatchObject({ state: 'review', revision: true });
      expect(history[1]).toMatchObject({ state: 'rejected', id: run.id });
      const compare = async () => (await admin.get(url + '/reviews/' + history[0].id)).data;
      expect(await compare()).toMatchObject({ body: 'Editor · API\nSimpler draft', previousBody: preview.body });
      const { db, schema } = await import('../src/platform/db/index.js');
      const { eq } = await import('drizzle-orm');
      const [parent] = await db.select().from(schema.agentRun).where(eq(schema.agentRun.id, run.id));
      await db.update(schema.agentRun).set({ privateBody: kind === 'anthropic' ? null : 'Altered source' })
        .where(eq(schema.agentRun.id, parent!.id));
      expect(await compare()).toMatchObject({ body: 'Editor · API\nSimpler draft', previousBody: null });
      expect((await action('accept', { runId: history[0].id })).status).toBe(200);
      const partial = (await admin.get(url + '/history/' + history[0].id)).data;
      expect(partial.incomplete).toBe(true);
      expect(partial.versions).toMatchObject([{ state: 'accepted', feedback: 'Use simpler language' }]);
      expect((await admin.get(url + '/history/' + run.id)).status).toBe(409);
      expect((await admin.post(url, { ...revise, opId: op() })).status).toBe(409);
      for (const [status, failure] of [[401, 'access'], [429, 'quota'], [503, 'provider'], [504, 'timeout']] as const) {
        if (status === 504) send.mockRejectedValueOnce(new DOMException('private diagnostic', 'TimeoutError'));
        else send.mockResolvedValueOnce(Response.json({ error: { message: 'private diagnostic' } }, { status }));
        expect((await start()).status).toBe(200);
        for (let i = 0; i < 20 && (await runOneJob()); i++) {}
        const failed = (await admin.get(url)).data.runs[0];
        expect(failed).toMatchObject({ state: 'failed', failure });
        expect(JSON.stringify(failed)).not.toContain('private diagnostic');
      }
      expect((await start()).status).toBe(200);
      applyAi({ ...connection, baseUrl: 'https://changed.test' });
      for (let i = 0; i < 20 && (await runOneJob()); i++) {}
      expect((await admin.get(url)).data.runs[0]).toMatchObject({state:'failed',failure:'configuration'});
      expect((await admin.get(url)).data.usage).toEqual({ used: 9, limit: 9 });
      applyAi(connection);
      expect((await start()).status).toBe(403);
      expect(send).toHaveBeenCalledTimes(6);
      const inbox = (await admin.get('/api/notifications')).data.items;
      expect(inbox.filter((n: { kind: string }) => n.kind === 'agent_review')).toHaveLength(2);
      expect(inbox.filter((n: { kind: string }) => n.kind === 'agent_failed')).toHaveLength(5);
      expect(JSON.stringify(inbox)).not.toContain('private diagnostic');
      expect(JSON.stringify(inbox)).not.toContain('Use simpler language');
      const report = '/api/projects/' + pid + '/agents/usage';
      const rows = (await admin.get(report)).data;
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({agentId, channel:'api', provider:'draft.test',model:'fixture',starts:7,automatic:0,revisions:1,measured:2,input:246,output:90}),
        expect.objectContaining({agentId:null,starts:2,measured:1,input:123,output:45})
      ]));
      expect(rows).toHaveLength(2);
      expect(JSON.stringify(rows)).not.toContain('Three fictional updates');
      await db.update(schema.agentUsage).set({created:new Date(Date.now()-2*86400000)}).where(eq(schema.agentUsage.projectId,pid));
      expect((await admin.get(report)).data).toEqual([]);
      expect((await admin.get(report+'?days=30')).data).toEqual(rows);
      await action('disable');
      expect((await admin.get(report)).status).toBe(404);
    } finally {
      config.agentDailyLimit = oldLimit;
      vi.unstubAllGlobals();
      applyAi(null);
      config.agents = original;
    }
  });

  it('pins local models to a keyless endpoint and never falls back to the instance provider', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const { applyAi } = await import('../src/modules/ai/client.js');
    const { runOneJob } = await import('../src/platform/jobs.js');
    const { createServer } = await import('node:http');
    const original = { agents: config.agents, agentLocalUrl: config.agentLocalUrl, agentLocalModels: config.agentLocalModels };
    const calls: { path?: string; authorized: boolean; model: string }[] = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const part of req) body += part;
      calls.push({ path: req.url, authorized: !!req.headers.authorization, model: JSON.parse(body).model });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Local draft' } }], usage: { prompt_tokens: 120, completion_tokens: 30 } }));
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing local address');
      config.agents = true;
      config.agentLocalUrl = 'http://127.0.0.1:' + address.port + '/v1';
      config.agentLocalModels = ['first', 'writer:small'];
      applyAi(null);
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Local' })).data.id;
      const task = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Local task' })).data;
      const url = '/api/tasks/' + task.id + '/agents';
      const action = (action: string, data: object = {}) => admin.post(url, { opId: op(), action, ...data });
      await action('enable');
      const panel = (await admin.get(url)).data;
      expect(panel.provider).toBeNull();
      expect(panel.providers).toHaveLength(2);
      expect(calls).toHaveLength(0);
      const { target } = panel.providers[1];
      expect((await admin.post('/api/projects/' + pid + '/agents/test', { opId: op(), target })).data).toEqual({ connected: true });
      const fields = { name: 'Local editor', instructions: 'Draft a short text', target };
      expect((await action('createApi', { ...fields, target: '0'.repeat(64) })).status).toBe(403);
      expect((await action('createApi', fields)).status).toBe(200);
      const agentId = (await admin.get(url)).data.agents[0].id;
      const start = () => action('start', { agentId, version: task.version, target });
      expect((await start()).status).toBe(200);
      for (let i = 0; i < 20 && (await runOneJob()); i++) {}
      const run = (await admin.get(url)).data.runs[0];
      expect(run.state).toBe('review');
      expect(calls).toEqual(Array(2).fill({ path: '/v1/chat/completions', authorized: false, model: 'writer:small' }));
      await action('accept', { runId: run.id });
      expect((await start()).status).toBe(200);
      applyAi({ kind: 'openai', model: 'writer:small', baseUrl: config.agentLocalUrl, keySealed: null });
      config.agentLocalModels = ['first'];
      for (let i = 0; i < 20 && (await runOneJob()); i++) {}
      expect((await admin.get(url)).data.runs[0]).toMatchObject({ state: 'failed', failure: 'configuration' });
      expect((await start()).status).toBe(403);
      expect(calls).toHaveLength(2);
    } finally {
      server.close();
      Object.assign(config, original);
      applyAi(null);
    }
  });

  it('scopes MCP task reads to a confirmed device and live attempt without implicit claims', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const original = config.agents;
    config.agents = true;
    try {
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Bridge' })).data.id;
      const task = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Private draft' })).data;
      const url = '/api/tasks/' + task.id + '/agents';
      const action = (action: string, fields: object = {}) => admin.post(url, { opId: op(), action, ...fields });
      await action('enable');
      async function device(name: string) {
        const { code, agentId } = (await action('pair', { name })).data;
        const key = randomBytes(32).toString('hex');
        await client(app).post('/api/agents/v1/redeem', { code, device: 'Werft MCP', credential: createHash('sha256').update(key).digest('hex') });
        const work = (action: string, fields: object = {}) =>
          app.request('/api/agents/v1/work', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
            body: JSON.stringify({ opId: op(), action, ...fields }),
          });
        expect(await (await work('heartbeat')).json()).toEqual({ pending: true });
        await action('confirm', { agentId });
        return { agentId, work };
      }
      const { agentId, work } = await device('Writer');
      const other = await device('Reviewer');
      const start = { agentId, version: task.version };
      expect((await action('start', start)).status).toBe(403);
      await setAi(workspaceId, false);
      expect((await action('start', { ...start, allowMcp: true })).status).toBe(403);
      await setAi(workspaceId, true);
      expect((await action('start', { ...start, allowMcp: true })).status).toBe(200);
      await setAi(workspaceId, false);
      expect(await (await work('claim')).json()).toEqual({ idle: true });
      await setAi(workspaceId, true);
      expect(await (await work('heartbeat')).json()).toEqual({ ok: true });
      expect((await admin.get(url)).data.runs[0].state).toBe('queued');
      const { runId, attempt } = (await (await work('claim')).json()) as { runId: string; attempt: number };
      const read = { runId, attempt, opId: op() };
      await setAi(workspaceId, false);
      expect(await (await work('context', read)).json()).toEqual({ cancelled: true });
      expect(await (await work('renew', { runId, attempt })).json()).toEqual({ cancelled: true });
      await setAi(workspaceId, true);
      expect((await other.work('context', read)).status).toBe(404);
      expect((await work('context', { runId, attempt: attempt + 1 })).status).toBe(409);
      expect(await (await work('context', read)).json()).toMatchObject({ title: 'Private draft', runId, attempt });
      expect(await (await work('context', read)).json()).toEqual({ retry: true });
      expect((await work('result', { runId, attempt, text: 'First version' })).status).toBe(200);
      expect((await work('context', { runId, attempt })).status).toBe(409);
      expect((await admin.get(url)).data.runs[0].state).toBe('review');
      await action('reject', { runId });
      expect((await admin.get('/api/tasks/' + task.id + '/comments')).data.items).toEqual([]);
      expect((await admin.get('/api/tasks/' + task.id + '/attachments')).data.items).toEqual([]);
      await action('start', { ...start, allowMcp: true });
      const next = (await (await work('claim')).json()) as { runId: string; attempt: number };
      const { db, schema } = await import('../src/platform/db/index.js');
      const { eq } = await import('drizzle-orm');
      await db
        .update(schema.agentRun)
        .set({ lease: new Date(0) })
        .where(eq(schema.agentRun.id, next.runId));
      expect((await work('context', { runId: next.runId, attempt: next.attempt })).status).toBe(409);
      expect(await (await work('claim')).json()).toEqual({ cancelled: true });
      expect((await admin.get(url)).data.runs[0]).toMatchObject({ state: 'failed', failure: 'timeout' });
      await action('revoke', { agentId });
      expect((await work('heartbeat')).status).toBe(403);
      expect((await work('context', read)).status).toBe(403);
    } finally {
      config.agents = original;
    }
  });

  it('starts on a new assignment only under the acknowledged rule and rolls back denied starts', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const { applyAi } = await import('../src/modules/ai/client.js');
    const { runOneJob } = await import('../src/platform/jobs.js');
    const original = { agents: config.agents, agentDailyLimit: config.agentDailyLimit };
    config.agents = true;
    config.agentDailyLimit = 1;
    try {
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Rules' })).data.id;
      const task = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Rule fixture' })).data;
      const url = '/api/tasks/' + task.id + '/agents';
      const team = '/api/projects/' + pid + '/agents';
      const panel = async () => (await admin.get(url)).data;
      const member = await inviteNewUser(app, cookie, workspaceId, 'rules@werft.test');
      await admin.post('/api/projects/' + pid + '/members', { opId: op(), userId: member.id });
      await admin.post(team, { opId: op(), action: 'enable' });
      applyAi({ kind: 'openai', model: 'fixture', baseUrl: 'https://fixture.invalid', keySealed: null });
      const { target } = (await panel()).provider;
      await admin.post(team, { opId: op(), action: 'createApi', name: 'Editor', instructions: 'Draft', target });
      const agent = (await panel()).agents[0];
      expect(agent.startOnAssign).toBe(false);
      const agentId = agent.id;
      const rule = { action: 'assignmentRule', agentId, opId: op(), ruleRevision: null, startOnAssign: true, target };
      const assign = { action: 'assign', agentId, assignmentRevision: null, version: task.version };
      expect((await client(app, member.cookie).post(team, rule)).status).toBe(403);
      expect((await admin.post(team, rule)).status).toBe(200);
      expect((await admin.post(team, { ...rule, opId: op() })).status).toBe(409);
      const ruleRevision = (await panel()).agents[0].ruleRevision;
      expect((await admin.post(url, { ...assign, opId: op() })).status).toBe(409);
      const trigger = { ...assign, ruleRevision, startOnAssign: true, target, opId: op() };
      expect((await admin.post(url, { ...trigger, opId: op(), target: '0'.repeat(64) })).status).toBe(403);
      expect((await panel()).assignment).toBeNull();
      const send = vi.fn(async () => Response.json({ choices: [{ message: { content: 'Automatic result' } }] }));
      vi.stubGlobal('fetch', send);
      for (const res of await Promise.all([admin.post(url, trigger), admin.post(url, trigger)])) expect(res.status).toBe(200);
      for (let i = 0; i < 20 && (await runOneJob()); i++) {}
      const result = await panel();
      expect(result.runs).toHaveLength(1);
      expect(result.runs[0]).toMatchObject({ state: 'review', automatic: true, mine: true });
      expect(result.usage.used).toBe(1);
      expect((await admin.get(team + '/usage?days=1')).data).toEqual([expect.objectContaining({ agentId, starts: 1, automatic: 1, revisions: 0 })]);
      expect(send).toHaveBeenCalledTimes(1);
      await admin.post(url, { opId: op(), action: 'accept', runId: result.runs[0].id });
      expect((await admin.post(url, { ...assign, action: 'unassign', assignmentRevision: result.assignment.revision, opId: op() })).status).toBe(200);
      expect((await admin.post(url, { ...trigger, opId: op() })).status).toBe(403);
      expect((await panel()).assignment).toBeNull();
      config.agentDailyLimit = 5;
      const cap = { action: 'profile', agentId, icon: 'pen', role: '', leadOnly: false, dailyLimit: 1 };
      expect((await client(app, member.cookie).post(team, { ...cap, opId: op() })).status).toBe(403);
      expect((await admin.post(team, { ...cap, opId: op() })).status).toBe(200);
      expect((await panel()).agents[0]).toMatchObject({ today: 1, dailyLimit: 1 });
      expect((await admin.post(team, { ...cap, dailyLimit: null, opId: op() })).status).toBe(409);
      expect((await admin.post(url, { ...trigger, opId: op() })).status).toBe(403);
      expect((await panel()).assignment).toBeNull();
      expect((await admin.post(team, { ...rule, opId: op(), ruleRevision, startOnAssign: false })).status).toBe(200);
      expect((await admin.post(url, { ...trigger, opId: op() })).status).toBe(409);
      expect((await admin.post(url, { ...assign, ruleRevision: (await panel()).agents[0].ruleRevision, opId: op() })).status).toBe(200);
      expect((await panel()).runs).toHaveLength(1);
      const manual = { action: 'start', agentId, target, version: task.version };
      expect((await admin.post(url, { ...manual, opId: op() })).status).toBe(403);
      expect((await panel()).usage.used).toBe(1);
      expect((await admin.post(team, { ...cap, previousLimit: 1, dailyLimit: 2, opId: op() })).status).toBe(200);
      const other = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Concurrent start' })).data;
      const outcomes = await Promise.all([
        admin.post(url, { ...manual, opId: op() }),
        admin.post('/api/tasks/' + other.id + '/agents', { ...manual, version: other.version, opId: op() }),
      ]);
      expect(outcomes.map((res) => res.status).sort()).toEqual([200, 403]);
      expect((await panel()).usage.used).toBe(2);
      expect((await admin.post(team, { ...cap, previousLimit: 2, dailyLimit: null, opId: op() })).status).toBe(200);
      expect((await panel()).agents[0]).toMatchObject({ today: 2, dailyLimit: null });
    } finally {
      vi.unstubAllGlobals();
      applyAi(null);
      Object.assign(config, original);
    }
  });
  it('serializes daily starts, skips missed or blocked slots and supports cancellation', async () => {
    await resetDatabase();
    const { config } = await import('../src/app/config.js');
    const { applyAi } = await import('../src/modules/ai/client.js');
    const { sweepAgentSchedules } = await import('../src/modules/agents/schedules.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const original = { agents: config.agents, agentDailyLimit: config.agentDailyLimit };
    config.agents = true;
    config.agentDailyLimit = 1;
    try {
      const app = await makeApp();
      const { cookie, workspaceId } = await setupInstance(app);
      const admin = client(app, cookie);
      const pid = (await admin.post('/api/workspaces/' + workspaceId + '/projects', { opId: op(), name: 'Rules' })).data.id;
      const task = (await admin.post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Rule fixture' })).data;
      const url = '/api/tasks/' + task.id + '/agents';
      const team = '/api/projects/' + pid + '/agents';
      const panel = async () => (await admin.get(url)).data;
      const member = await inviteNewUser(app, cookie, workspaceId, 'rules@werft.test');
      await admin.post('/api/projects/' + pid + '/members', { opId: op(), userId: member.id });
      await admin.post(team, { opId: op(), action: 'enable' });
      applyAi({ kind: 'openai', model: 'fixture', baseUrl: 'https://fixture.invalid', keySealed: null });
      const { target } = (await panel()).provider;
      await admin.post(team, { opId: op(), action: 'createApi', name: 'Editor', instructions: 'Draft', target });
      const agent = (await panel()).agents[0];
      expect(agent.startOnAssign).toBe(false);
      const agentId = agent.id;
      const base = { agentId, version: task.version };
      await admin.post(url, { ...base, action: 'assign', opId: op(), assignmentRevision: null });
      const schedule = { ...base, action: 'schedule', dailyAt: '08:30', target, assignmentRevision: (await panel()).assignment.revision };
      expect((await client(app, member.cookie).post(url, { ...schedule, opId: op() })).status).toBe(403);
      expect((await admin.post(url, { ...schedule, target: undefined, opId: op() })).status).toBe(403);
      expect((await admin.post(url, { ...schedule, dailyAt: '25:61', opId: op() })).status).toBe(400);
      expect((await admin.post(url, { ...schedule, opId: op() })).status).toBe(200);
      expect((await panel()).assignment.nextStart).toContain('T08:30:00');
      expect((await admin.post(url, { ...schedule, opId: op() })).status).toBe(409);
      const due = (age: number) => db.update(schema.taskAgent).set({ nextStart: new Date(Date.now() - age) })
        .where(eq(schema.taskAgent.taskId, task.id));
      const [saved] = await db.select().from(schema.taskAgent).where(eq(schema.taskAgent.taskId, task.id));
      // Before migration 0200 only the next UTC instant was stored.
      const legacy = new Date(saved!.nextStart!.getTime() - 2 * 86400000);
      await db.update(schema.taskAgent).set({ schedule: null, nextStart: legacy }).where(eq(schema.taskAgent.taskId, task.id));
      await sweepAgentSchedules();
      expect((await panel()).assignment.nextStart).toBe(saved!.nextStart!.toISOString());
      const owner = (scheduledBy: string | null) => db.update(schema.taskAgent).set({ scheduledBy }).where(eq(schema.taskAgent.taskId, task.id));
      await owner(member.id);
      await due(1000);
      await sweepAgentSchedules();
      expect((await panel()).assignment.skipped).toBe(true);
      expect((await panel()).runs).toHaveLength(0);
      await owner(saved!.scheduledBy);
      await setAi(workspaceId, false);
      await due(1000);
      await sweepAgentSchedules();
      expect((await panel()).runs).toHaveLength(0);
      await setAi(workspaceId, true);
      await due(3600000);
      await sweepAgentSchedules();
      expect((await panel()).assignment.skipped).toBe(true);
      expect((await panel()).runs).toHaveLength(0);
      await due(1000);
      await Promise.all([sweepAgentSchedules(), sweepAgentSchedules()]);
      const data = await panel();
      expect(data.runs).toMatchObject([{ scheduled: true, automatic: false, state: 'queued' }]);
      expect(data.assignment.skipped).toBe(false);
      expect(Date.parse(data.assignment.nextStart)).toBeGreaterThan(Date.now());
      config.agentDailyLimit = 5;
      expect(data.usage.used).toBe(1);
      await due(1000);
      await sweepAgentSchedules();
      expect((await panel()).assignment.skipped).toBe(true);
      expect((await panel()).usage.used).toBe(1);
      expect((await admin.post(url, { ...schedule, assignmentRevision: data.assignment.revision, dailyAt: null, opId: op() })).status).toBe(200);
      const cleared = (await panel()).assignment;
      expect(cleared.nextStart).toBeNull();
      expect(cleared.schedule).toBeNull();
      const weekly = { ...base, action: 'schedule', target, assignmentRevision: cleared.revision };
      const rule = { time: '17:20', timeZone: 'Europe/Berlin', weekdays: [1, 4] };
      for (const invalid of [{ weekdays: [] }, { weekdays: [1, 1] }, { weekdays: [7] }, { timeZone: 'Invalid/Zone' }]) {
        expect((await admin.post(url, { ...weekly, schedule: { ...rule, ...invalid }, opId: op() })).status).toBe(400);
      }
      expect((await admin.post(url, { ...weekly, schedule: rule, opId: op() })).status).toBe(200);
      const planned = (await panel()).assignment;
      expect(planned.schedule).toEqual(rule);
      await due(3600000);
      await sweepAgentSchedules();
      expect((await panel()).assignment.nextStart).toEqual(planned.nextStart);
      const list = async () => (await admin.get(team)).data.schedules;
      expect((await client(app, member.cookie).get(team)).data.schedules).toEqual([]);
      expect(await list()).toMatchObject([{ taskId: task.id, title: task.title, schedule: rule, revision: planned.revision }]);
      await db.update(schema.task).set({ archivedAt: new Date() }).where(eq(schema.task.id, task.id));
      expect(await list()).toEqual([]);
      await db.update(schema.task).set({ archivedAt: null }).where(eq(schema.task.id, task.id));
      const pause = { ...weekly, assignmentRevision: planned.revision, schedule: rule, paused: true };
      expect((await client(app, member.cookie).post(url, { ...pause, opId: op() })).status).toBe(403);
      expect((await admin.post(url, { ...pause, opId: op() })).status).toBe(200);
      expect((await admin.post(url, { ...pause, opId: op() })).status).toBe(409);
      const [paused] = await list();
      expect(paused).toMatchObject({ nextStart: null, schedule: rule });
      await sweepAgentSchedules();
      expect((await panel()).assignment.nextStart).toBeNull();
      const edited = { ...rule, time: '11:45', weekdays: [3] };
      expect((await admin.post(url, { ...pause, assignmentRevision: paused.revision, schedule: edited, opId: op() })).status).toBe(200);
      const [savedPause] = await list();
      expect(savedPause).toMatchObject({ nextStart: null, schedule: edited });
      const resume = { ...weekly, assignmentRevision: savedPause.revision, schedule: edited };
      expect((await admin.post(url, { ...resume, target: undefined, opId: op() })).status).toBe(403);
      expect((await admin.post(url, { ...resume, opId: op() })).status).toBe(200);
      const [resumed] = await list();
      expect(Date.parse(resumed.nextStart)).toBeGreaterThan(Date.now());
      expect((await admin.post(url, { ...weekly, assignmentRevision: resumed.revision, dailyAt: null, opId: op() })).status).toBe(200);
      expect(await list()).toEqual([]);
      expect((await panel()).assignment.agentId).toBe(agentId);
    } finally {
      applyAi(null);
      Object.assign(config, original);
    }
  });
});

async function setAi(workspaceId: string, ai: boolean) {
  const { db, schema } = await import('../src/platform/db/index.js');
  const { eq } = await import('drizzle-orm');
  await db.update(schema.workspace).set({ settings: { policies: { ai } } }).where(eq(schema.workspace.id, workspaceId));
}
