import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { db, schema as s } from '../src/platform/db/index.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const none = { files: false, properties: false, people: false, comments: false, subtasks: false };
const all = { files: true, properties: true, people: true, comments: true, subtasks: true };
dbDescribe('Aufgabenfreigabe mit wählbarem Umfang', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, cookie: string, pid: string, tid: string, aid: string, fid: string, folder: string, area: string, foreign: string;
  let member: { cookie: string; id: string }, outsider: { cookie: string; id: string }, guest: string;
  const as = () => client(app, cookie);
  const upload = async (path: string, name: string, body: string) => {
    const r = await app.request(`${path}${path.includes('?') ? '&' : '?'}opId=${op()}`, { method: 'POST', headers: { cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': name, 'x-werft-upload': '1' }, body });
    expect(r.status).toBe(201); return r.json();
  };
  const share = async (scope?: typeof all, extra = {}) => {
    const r = await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: tid, ...(scope ? { taskScope: scope } : {}), ...extra });
    expect(r.status).toBe(201); return { ...r.data, path: `/api${new URL(r.data.url).pathname}` };
  };
  const view = async (path: string) => { const r = await app.request(path); expect(r.status).toBe(200); return r.json(); };
  const filePath = (path: string, kind = 'attachment', id = aid) => `${path}/task-files/${kind}/${id}`;
  const denied = async (path: string, status = 404) => {
    for (const suffix of ['', '?inline=1', '/preview', '/preview.pdf']) expect((await app.request(path + suffix)).status, path + suffix).toBe(status);
  };
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const admin = await setupInstance(app); cookie = admin.cookie;
    member = await inviteNewUser(app, cookie, admin.workspaceId, 'ben@werft.test');
    outsider = await inviteNewUser(app, cookie, admin.workspaceId, 'extern@werft.test');
    pid = (await as().post(`/api/workspaces/${admin.workspaceId}/projects`, { opId: op(), name: 'Freigegebene Messe' })).data.id;
    await as().post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id });
    const created = await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand aufbauen', priority: 2, dueDate: '2026-12-01', assigneeIds: [member.id] });
    expect(created.status, JSON.stringify(created.data)).toBe(201); tid = created.data.id;
    expect((await as().patch(`/api/tasks/${tid}`, { opId: op(), expectedVersion: created.data.version, patch: { description: 'Beginn um neun' } })).status).toBe(200);
    await as().post(`/api/tasks/${tid}/checklist`, { opId: op(), text: 'Strom prüfen' });
    await as().post(`/api/tasks/${tid}/comments`, { opId: op(), body: `Bitte <@${member.id}> prüfen.` });
    const child = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Tische stellen', parentId: tid })).data;
    await as().post(`/api/tasks/${child.id}/comments`, { opId: op(), body: 'Nicht rekursiv teilen' });
    const person = (await as().post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Kontakt', kind: 'person' })).data;
    const text = (await as().post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Standnummer', kind: 'text' })).data;
    expect((await as().patch(`/api/tasks/${tid}/fields`, { opId: op(), set: { [person.id]: member.id, [text.id]: 'B12' } })).status).toBe(200);
    const oldField = (await as().post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Frühere Angaben', kind: 'text' })).data;
    await as().patch(`/api/tasks/${tid}/fields`, { opId: op(), set: { [oldField.id]: 'Historischer Wert' } });
    const otherList = (await as().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Andere Liste' })).data;
    await as().patch(`/api/fields/${oldField.id}`, { opId: op(), expectedVersion: oldField.version, patch: { listIds: [otherList.id] } });
    const label = (await as().post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Messe', color: 'blue' })).data;
    expect((await as().patch(`/api/tasks/${tid}/labels`, { opId: op(), add: [label.id] })).status).toBe(200);
    aid = (await upload(`/api/tasks/${tid}/attachments`, 'Briefing.txt', '0123456789')).id;
    const other = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Andere Aufgabe' })).data;
    foreign = (await upload(`/api/tasks/${other.id}/attachments`, 'Geheim.txt', 'nicht geteilt')).id;
    area = randomUUID(); await as().post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Dokumente' });
    folder = (await as().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Unterlagen', areaId: area })).data.id;
    fid = (await upload(`/api/projects/${pid}/files?folder=${folder}`, 'Plan.txt', 'Planinhalt')).file.id;
    expect((await as().put(`/api/files/${fid}/links`, { opId: op(), taskId: tid, on: true })).status).toBe(200);
    const invitation = (await as().post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@werft.test', access: 'edit', wholeProject: true, areaIds: [] })).data;
    guest = cookieFrom((await client(app).post(`/api/invitations/${invitation.acceptUrl.split('/').pop()}/accept`, { name: 'Gast', password: 'geheim-1234' })).res);
  });

  it('alte Links bleiben minimal, auch bei NULL nach Migration oder Verlängerung', async () => {
    const l = await share();
    await db.update(s.shareLink).set({ taskScope: null }).where(eq(s.shareLink.id, l.id));
    const content = (await view(l.path)).task;
    expect(content).toMatchObject({ description: 'Beginn um neun', checklist: [{ text: 'Strom prüfen', done: false }] });
    for (const key of ['files', 'properties', 'assignees', 'comments', 'subtasks', 'labels']) expect(content).not.toHaveProperty(key);
    expect((await as().get(`/api/shares/${l.id}`)).data.taskScope).toEqual(none);
    expect((await as().patch(`/api/shares/${l.id}`, { opId: op(), patch: { expiresOn: null } })).status).toBe(200);
    expect((await view(l.path)).task).toEqual(content);
    await denied(filePath(l.path));
  });

  it('selektiver Umfang enthält nur gewählte Eigenschaften, Namen und flache Unteraufgaben', async () => {
    const l = await share(all), dto = await view(l.path);
    expect(dto.task.properties).toEqual(expect.arrayContaining([{ name: 'Priorität', value: 'Hoch' }, { name: 'Standnummer', value: 'B12' }, { name: 'Kontakt', value: 'ben' }]));
    expect(dto.task.assignees).toEqual(['ben']);
    expect(dto.task.labels).toEqual(['Messe']);
    expect(dto.task.comments).toEqual([{ body: 'Bitte ben prüfen.', author: 'Ada Admin', at: expect.any(String) }]);
    expect(dto.task.subtasks).toEqual([{ title: 'Tische stellen', status: expect.any(String), done: false, dueDate: null }]);
    expect(dto.task.files.map((f: { name: string }) => f.name)).toEqual(['Briefing.txt', 'Plan.txt']);
    const serialized = JSON.stringify(dto);
    for (const hidden of [member.id, 'ben@werft.test', 'createdBy', 'storageKey', 'workspaceId', 'Historischer Wert', 'Nicht rekursiv teilen', '/api/files/', '/api/attachments/']) expect(serialized).not.toContain(hidden);
    const limited = await share({ ...all, people: false, files: false });
    const task = (await view(limited.path)).task;
    expect(task.assignees).toBeUndefined(); expect(task.files).toBeUndefined();
    expect(task.properties.some((p: { name: string }) => p.name === 'Kontakt')).toBe(false);
    expect(task.comments[0]).toEqual({ body: 'Bitte Person prüfen.', at: expect.any(String) });
    await denied(filePath(limited.path));
  });

  it('Entwurfsvorschau verwendet dieselben Inhalte ohne Link oder Abrufprotokoll', async () => {
    const l = await share(all);
    const before = await db.select().from(s.shareAccess);
    const preview = await as().post(`/api/projects/${pid}/shares/task-preview`, { targetId: tid, taskScope: all });
    expect(preview.status).toBe(200); expect(preview.res.headers.get('cache-control')).toContain('no-store');
    expect(await db.select().from(s.shareAccess)).toEqual(before);
    const { files: pf, ...pt } = preview.data.task;
    const { files: vf, ...vt } = (await view(l.path)).task;
    expect(pt).toEqual(vt); expect(pf.map((f: { name: string }) => f.name)).toEqual(vf.map((f: { name: string }) => f.name));
    expect((await as().get(`/api/projects/${pid}/shares?target=${tid}`)).data.items).toHaveLength(1);
    for (const auth of [undefined, outsider.cookie, guest]) {
      const r = await client(app, auth).post(`/api/projects/${pid}/shares/task-preview`, { targetId: tid, taskScope: all });
      expect([401, 403, 404]).toContain(r.status);
    }
  });

  it('Dateien: nur zugehörige Ressourcen, sichere Header, Byte-Ranges und Office-Zustand ohne interne IDs', async () => {
    const l = await share(all), path = filePath(l.path);
    const r = await app.request(path, { headers: { range: 'bytes=2-5' } });
    expect(r.status).toBe(206); expect(await r.text()).toBe('2345');
    expect(r.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await app.request(path, { headers: { range: 'bytes=99-' } })).status).toBe(416);
    expect(await view(filePath(l.path, 'file', fid) + '/preview')).toEqual({ state: 'none', reason: null, pages: null, sheets: null });
    await denied(filePath(l.path, 'attachment', foreign));
    await denied(filePath(l.path, 'file', aid));
    await denied(filePath(l.path, 'attachment', randomUUID()));
  });

  it('bekannte Datei-URLs werden bei Team-Bereich, gelöschter Verknüpfung oder Papierkorb sofort gesperrt', async () => {
    const l = await share(all), path = filePath(l.path, 'file', fid);
    expect((await app.request(path)).status).toBe(200);
    await db.update(s.area).set({ visibility: 'team' }).where(eq(s.area.id, area));
    expect((await view(l.path)).task.files.map((f: { name: string }) => f.name)).toEqual(['Briefing.txt']);
    await denied(path);
    await db.update(s.area).set({ visibility: 'project' }).where(eq(s.area.id, area));
    expect((await app.request(path)).status).toBe(200);
    await as().put(`/api/files/${fid}/links`, { opId: op(), taskId: tid, on: false }); await denied(path);
    await as().put(`/api/files/${fid}/links`, { opId: op(), taskId: tid, on: true });
    await db.update(s.file).set({ deletedAt: new Date() }).where(eq(s.file.id, fid)); await denied(path);
    await db.update(s.file).set({ deletedAt: null }).where(eq(s.file.id, fid));
    await db.update(s.attachment).set({ deletedAt: new Date() }).where(eq(s.attachment.id, aid)); await denied(filePath(l.path));
    await db.update(s.attachment).set({ deletedAt: null }).where(eq(s.attachment.id, aid));
  });

  it('Umfang ändern braucht die aktuelle Version; Entzug sperrt auch Vorschauen', async () => {
    const l = await share(all);
    expect((await as().patch(`/api/shares/${l.id}`, { opId: op(), patch: { taskScope: none } })).status).toBe(422);
    const changed = await as().patch(`/api/shares/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { taskScope: none } });
    expect(changed.status).toBe(200); expect(changed.data.version).toBe(l.version + 1);
    const stale = await as().patch(`/api/shares/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { taskScope: all } });
    expect(stale.status).toBe(409); expect((await view(l.path)).task.files).toBeUndefined(); await denied(filePath(l.path));
    expect((await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'file', targetId: fid, taskScope: all })).status).toBe(422);
  });

  it('Passwort, Ablauf, Widerruf, abgeschaltetes Teilen und archivierte Inhalte schützen jeden Dateipfad', async () => {
    const l = await share(all, { password: 'geheim' }), path = filePath(l.path);
    await denied(path, 401);
    const unlock = await client(app).post(`${l.path}/unlock`, { password: 'geheim' });
    expect(unlock.status).toBe(200);
    const pass = unlock.data.pass;
    expect((await app.request(path + `?p=${pass}`)).status).toBe(200);
    expect((await app.request(path + `/preview?p=${pass}`)).status).toBe(200);
    // Auch ein gültiger Passwortnachweis hebt keine spätere Sperre auf.
    const checkBlocked = async () => {
      for (const suffix of ['', '/preview', '/preview.pdf']) expect((await app.request(path + suffix + `?p=${pass}`)).status).toBe(404);
    };
    await db.update(s.shareLink).set({ expiresOn: '2000-01-01' }).where(eq(s.shareLink.id, l.id)); await checkBlocked();
    await db.update(s.shareLink).set({ expiresOn: null }).where(eq(s.shareLink.id, l.id));
    await db.update(s.task).set({ archivedAt: new Date() }).where(eq(s.task.id, tid)); await checkBlocked();
    await db.update(s.task).set({ archivedAt: null }).where(eq(s.task.id, tid));
    const [p] = await db.select().from(s.project).where(eq(s.project.id, pid));
    await db.update(s.project).set({ settings: { ...p!.settings, sharing: 'off' } }).where(eq(s.project.id, pid)); await checkBlocked();
    await db.update(s.project).set({ settings: p!.settings }).where(eq(s.project.id, pid));
    await as().del(`/api/shares/${l.id}`, { opId: op() }); await checkBlocked();
  });

  it('geänderte Teilerechte gelten auch beim nachträglichen Erweitern des Umfangs', async () => {
    const m = client(app, member.cookie);
    const l = (await m.post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'task', targetId: tid })).data;
    const [p] = await db.select().from(s.project).where(eq(s.project.id, pid));
    await db.update(s.project).set({ settings: { ...p!.settings, sharing: 'leads' } }).where(eq(s.project.id, pid));
    expect((await m.patch(`/api/shares/${l.id}`, { opId: op(), expectedVersion: l.version, patch: { taskScope: all } })).status).toBe(403);
    expect((await m.post(`/api/projects/${pid}/shares/task-preview`, { targetId: tid, taskScope: all })).status).toBe(403);
    await db.update(s.project).set({ settings: p!.settings }).where(eq(s.project.id, pid));
  });
});
