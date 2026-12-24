import { beforeAll, expect, it } from 'vitest';
import { eq, sql as query } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Arbeitsgruppen umorganisieren', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, source: string, target: string, pid: string, taskId: string, pageId: string;
  let member: Awaited<ReturnType<typeof inviteNewUser>>;
  let savedBlob: string;
  let moveBody: { opId: string; sourceId: string; targetId: string; fingerprint: string };
  const preview = () => admin.get(`/api/projects/${pid}/workspace-preview?sourceId=${source}&targetId=${target}`);
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    const setup = await setupInstance(app); source = setup.workspaceId; admin = client(app, setup.cookie);
    target = (await admin.post('/api/workspaces', { opId: op(), name: 'Zielgruppe' })).data.workspace.id;
    member = await inviteNewUser(app, setup.cookie, source, 'mara@werft.test');
    pid = (await admin.post(`/api/workspaces/${source}/projects`, { opId: op(), name: 'Umzug' })).data.id;
    expect((await admin.post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id })).status).toBe(201);
    taskId = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Bleibt dieselbe Aufgabe' })).data.id;
    await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Bleibt erhalten' });
    const { db, schema } = await import('../src/platform/db/index.js');
    pageId = crypto.randomUUID();
    await db.insert(schema.docPage).values({ id: pageId, projectId: pid, workspaceId: source, title: 'Protokoll', position: 'a' });
    await db.insert(schema.checklistItem).values({ id: crypto.randomUUID(), projectId: pid, workspaceId: source, taskId, text: 'Prüfen', position: 'a' });
    const files = await import('../src/platform/files.js');
    savedBlob = `${source}/${crypto.randomUUID()}`;
    const stored = await files.storeBuffer(Buffer.from('Datei bleibt beim Umzug'), savedBlob);
    await db.insert(schema.attachment).values({ projectId: pid, workspaceId: source, taskId, name: 'Plan.txt', mime: 'text/plain', storageKey: savedBlob, ...stored });
  });

  it('keine stillen Mitgliedschaften; fremde Arbeitsgruppe und fehlende Leitung bleiben geschützt', async () => {
    const p = await preview(); expect(p.status).toBe(200); expect(p.data.blockers.join()).toContain('mara');
    expect((await admin.post(`/api/projects/${pid}/workspace`, { opId: op(), sourceId: source, targetId: target, fingerprint: p.data.fingerprint })).status).toBe(422);
    expect((await client(app, member.cookie).get(`/api/workspaces/${source}/delete-preview`)).status).toBe(403);
    expect((await client(app, member.cookie).get(`/api/workspaces/${target}/delete-preview`)).status).toBe(404);
    const { db, schema } = await import('../src/platform/db/index.js');
    await db.insert(schema.workspaceMember).values({ workspaceId: target, userId: member.id, role: 'member' });
  });

  it('veraltete Vorschau abweisen, Projekt samt Unterinhalten und stabilen IDs atomar umziehen', async () => {
    const stale = (await preview()).data;
    const p = (await admin.get(`/api/projects/${pid}`)).data;
    await admin.patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { name: 'Umzug geprüft' } });
    expect((await admin.post(`/api/projects/${pid}/workspace`, { opId: op(), sourceId: source, targetId: target, fingerprint: stale.fingerprint })).status).toBe(409);
    const fresh = (await preview()).data; expect(fresh.blockers).toEqual([]);
    const body = { opId: op(), sourceId: source, targetId: target, fingerprint: fresh.fingerprint };
    moveBody = body;
    const moved = await admin.post(`/api/projects/${pid}/workspace`, body); expect(moved.status, JSON.stringify(moved.data)).toBe(200);
    expect((await admin.post(`/api/projects/${pid}/workspace`, body)).data).toEqual(moved.data);
    expect((await admin.get(`/api/projects/${pid}`)).data.workspaceId).toBe(target);
    expect((await client(app, member.cookie).get(`/api/tasks/${taskId}`)).status).toBe(200);
    const { db, schema } = await import('../src/platform/db/index.js');
    expect((await db.select().from(schema.docPage).where(eq(schema.docPage.id, pageId)))[0]?.workspaceId).toBe(target);
    expect((await db.select().from(schema.checklistItem).where(eq(schema.checklistItem.taskId, taskId)))[0]?.workspaceId).toBe(target);
    // Kein Projektinhalt darf mit der alten Mandanten-ID zurückbleiben, auch nicht in indirekten Kindtabellen.
    const tables = await db.execute(query`select table_name from information_schema.columns where table_schema = 'public' and column_name in ('project_id','workspace_id') group by table_name having count(*) = 2`);
    // Protokolle (Audit, Versand) halten fest, wo etwas geschah – sie sind Verlauf, kein Projektinhalt (ADR 0300/0301)
    for (const row of tables.filter((r) => !['audit_log', 'delivery_log'].includes(String(r.table_name)))) expect((await db.execute(query`select 1 from ${query.identifier(String(row.table_name))} where project_id = ${pid} and workspace_id <> ${target}`)).length, String(row.table_name)).toBe(0);
  });

  it('Löschen zählt Archiv und Papierkorb; Bestätigung und neue Inhalte schützen vor versehentlichem Löschen', async () => {
    const archived = (await admin.post(`/api/workspaces/${source}/projects`, { opId: op(), name: 'Archiv' })).data;
    await admin.patch(`/api/projects/${archived.id}`, { opId: op(), expectedVersion: archived.version, patch: { archived: true } });
    const trash = (await admin.post(`/api/workspaces/${source}/projects`, { opId: op(), name: 'Papierkorb' })).data;
    const extraTask = (await admin.post(`/api/projects/${trash.id}/tasks`, { opId: op(), title: 'Wird gelöscht' })).data.id;
    const { db: setupDb, schema: setupSchema } = await import('../src/platform/db/index.js');
    const files = await import('../src/platform/files.js');
    const deletedBlob = `${source}/${crypto.randomUUID()}`;
    const stored = await files.storeBuffer(Buffer.from('Wird entfernt'), deletedBlob);
    await setupDb.insert(setupSchema.attachment).values({ projectId: trash.id, workspaceId: source, taskId: extraTask, name: 'Alt.txt', mime: 'text/plain', storageKey: deletedBlob, ...stored });
    await admin.post(`/api/projects/${trash.id}/trash`, { opId: op(), expectedVersion: trash.version });
    let p = (await admin.get(`/api/workspaces/${source}/delete-preview`)).data;
    expect(p.projects).toHaveLength(2); expect(p.projects.some((x: any) => x.trashed)).toBe(true); expect(p.projects.some((x: any) => x.archived)).toBe(true);
    expect((await admin.post(`/api/workspaces/${source}/purge`, { opId: op(), fingerprint: p.fingerprint, confirmName: 'falsch', confirmDelete: true })).status).toBe(400);
    expect((await admin.post(`/api/workspaces/${source}/purge`, { opId: op(), fingerprint: p.fingerprint, confirmName: p.name, confirmDelete: false })).status).toBe(400);
    await admin.post(`/api/workspaces/${source}/projects`, { opId: op(), name: 'Neu dazu' });
    expect((await admin.post(`/api/workspaces/${source}/purge`, { opId: op(), fingerprint: p.fingerprint, confirmName: p.name, confirmDelete: true })).status).toBe(409);
    p = (await admin.get(`/api/workspaces/${source}/delete-preview`)).data;
    const body = { opId: op(), fingerprint: p.fingerprint, confirmName: p.name, confirmDelete: true };
    const result = await admin.post(`/api/workspaces/${source}/purge`, body); expect(result.status, JSON.stringify(result.data)).toBe(200);
    expect((await admin.post(`/api/workspaces/${source}/purge`, body)).data).toEqual(result.data);
    expect((await admin.get(`/api/workspaces/${source}`)).status).toBe(404);
    expect((await admin.get(`/api/projects/${archived.id}`)).status).toBe(404);
    expect((await admin.get(`/api/projects/${pid}`)).status).toBe(200);
    expect((await admin.post(`/api/projects/${pid}/workspace`, moveBody)).status).toBe(200);
    expect((await client(app, member.cookie).get('/api/me')).status).toBe(200);
    const { db, schema } = await import('../src/platform/db/index.js');
    expect((await db.select().from(schema.workspaceMember).where(eq(schema.workspaceMember.workspaceId, source))).length).toBe(0);
    expect((await db.select().from(schema.docPage).where(eq(schema.docPage.id, pageId))).length).toBe(1);
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) { /* einschließlich des dauerhaften Speicher-Aufräumauftrags */ }
    const { stat } = await import('node:fs/promises');
    const { config } = await import('../src/app/config.js');
    const { join } = await import('node:path');
    await expect(stat(join(config.dataDir, 'files', savedBlob))).resolves.toBeTruthy();
    await expect(stat(join(config.dataDir, 'files', deletedBlob))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
