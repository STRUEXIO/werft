import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { descriptionFromText } from '@werft/domain';

dbDescribe('Formatierte Aufgabenbeschreibung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let api: ReturnType<typeof client>;
  let other: ReturnType<typeof client>;
  let foreign: ReturnType<typeof client>;
  let memberId: string;
  let tid: string;
  let pid: string;
  let cookie: string;
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    const admin = await setupInstance(app); cookie = admin.cookie; api = client(app, admin.cookie);
    const member = await inviteNewUser(app, admin.cookie, admin.workspaceId, 'mention@werft.test'); memberId = member.id; other = client(app, member.cookie);
    const outsider = await inviteNewUser(app, admin.cookie, admin.workspaceId, 'outside@werft.test'); foreign = client(app, outsider.cookie);
    pid = (await api.post(`/api/workspaces/${admin.workspaceId}/projects`, { opId: op(), name: 'Editor' })).data.id;
    await api.post(`/api/projects/${pid}/members`, { opId: op(), userId: memberId });
    tid = (await api.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Beschreibung' })).data.id;
  });
  const patch = async (patch: unknown, version?: number) => api.patch(`/api/tasks/${tid}`, { opId: op(), expectedVersion: version ?? (await api.get(`/api/tasks/${tid}`)).data.version, patch });
  it('behält Formatierung und Klartextprojektion, meldet Erwähnungen einmal und schützt Konflikte', async () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Wichtig ', marks: [{ type: 'bold' }] }, { type: 'mention', attrs: { id: memberId } }, { type: 'text', text: ' Link', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] }] }] };
    const r = await patch({ descriptionDoc: doc }); expect(r.status).toBe(200); expect(r.data.descriptionDoc).toEqual(doc); expect(r.data.description).toBe(`Wichtig <@${memberId}> Link`);
    const again = await patch({ descriptionDoc: doc }); expect(again.status).toBe(200);
    expect((await other.get('/api/notifications')).data.items.filter((n: { kind: string }) => n.kind === 'mention')).toHaveLength(1);
    const conflict = await patch({ descriptionDoc: descriptionFromText('alter Stand') }, r.data.version);
    expect(conflict.status).toBe(409); expect(conflict.data.current.descriptionDoc).toEqual(doc);
  });
  it('alte Text-API ersetzt Formatierung ausdrücklich, interpretiert HTML niemals', async () => {
    const r = await patch({ description: '<img src=x onerror=alert(1)>' });
    expect(r.status).toBe(200); expect(r.data.descriptionDoc).toBeNull(); expect(r.data.description).toContain('<img');
    expect((await patch({ description: 'x', descriptionDoc: descriptionFromText('y') })).status).toBe(422);
  });
  it('weist HTML, Skriptlinks, Datenbilder und fremde Anhangreferenzen zurück', async () => {
    for (const node of [
      { type: 'html', text: '<script>bad</script>' },
      { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
      { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
      { type: 'image', attrs: { src: 'https://example.org/tracker.png' } },
    ]) expect((await patch({ descriptionDoc: { type: 'doc', content: [node] } })).status).toBe(400);
    expect((await patch({ descriptionDoc: { type: 'doc', content: [{ type: 'image', attrs: { src: '/api/attachments/00000000-0000-4000-8000-000000000000?inline=1' } }] } })).status).toBe(422);
  });
  it('speichert Bilder der eigenen Aufgabe, verhindert fremde Referenzen und hält öffentliche Personen-IDs zurück', async () => {
    const image = await app.request(`/api/tasks/${tid}/attachments?opId=${op()}`, { method: 'POST', headers: { cookie, origin: 'http://localhost:3999', 'content-type': 'image/png', 'x-file-name': 'Skizze.png', 'x-werft-upload': '1' }, body: new Uint8Array([137,80,78,71]) });
    expect(image.status).toBe(201); const attachment = await image.json();
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: memberId } }] }, { type: 'image', attrs: { src: `/api/attachments/${attachment.id}?inline=1`, alt: 'Skizze', title: null, width: null, height: null } }] };
    const saved = await patch({ descriptionDoc: doc }); expect(saved.status).toBe(200);
    const otherTask = (await api.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Andere Aufgabe' })).data;
    expect((await api.patch(`/api/tasks/${otherTask.id}`, { opId: op(), expectedVersion: otherTask.version, patch: { descriptionDoc: doc } })).status).toBe(422);
    const { taskContent } = await import('../src/modules/shares/taskContent.js');
    const publicTask = await taskContent(pid, tid, { files: false, people: false, comments: false, properties: false, subtasks: false }, () => { throw Error('Keine Dateien freigegeben'); });
    expect(publicTask.description).toContain('Person'); expect(JSON.stringify(publicTask)).not.toContain(memberId); expect(JSON.stringify(publicTask)).not.toContain('/api/attachments/');
  });
  it('hält Zugriffsgrenzen auch für Dokumente ein', async () => {
    expect((await client(app).get(`/api/tasks/${tid}`)).status).toBe(401);
    expect((await foreign.get(`/api/tasks/${tid}`)).status).toBe(404);
    expect((await foreign.patch(`/api/tasks/${tid}`, { opId: op(), expectedVersion: 1, patch: { descriptionDoc: descriptionFromText('x') } })).status).toBe(404);
    // Eine unbekannte ID darf selbst bei gültigem Dokument keine Inhalte offenlegen.
    expect((await other.patch('/api/tasks/00000000-0000-4000-8000-000000000000', { opId: op(), expectedVersion: 1, patch: { descriptionDoc: descriptionFromText('x') } })).status).toBe(404);
  });
  it('formatiert Kommentare, leitet Klartext selbst ab und erhält Autor- und Konfliktschutz', async () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Wichtige Rückmeldung', marks: [{ type: 'bold' }] }] }] };
    const r = await api.post(`/api/tasks/${tid}/comments`, { opId: op(), body: 'Diese gefälschte Projektion wird ignoriert', bodyDoc: doc });
    expect(r.status).toBe(201); expect(r.data).toMatchObject({ body: 'Wichtige Rückmeldung', bodyDoc: doc });
    const id = r.data.id;
    expect((await other.patch(`/api/comments/${id}`, { opId: op(), expectedVersion: r.data.version, body: 'Fremd', bodyDoc: doc })).status).toBe(403);
    const nextDoc = descriptionFromText('Bearbeitet');
    const update = await api.patch(`/api/comments/${id}`, { opId: op(), expectedVersion: r.data.version, body: 'Bearbeitet', bodyDoc: nextDoc });
    expect(update.status).toBe(200); expect(update.data.bodyDoc).toEqual(nextDoc);
    expect((await api.patch(`/api/comments/${id}`, { opId: op(), expectedVersion: r.data.version, body: 'Alt', bodyDoc: doc })).status).toBe(409);
    const plain = await api.patch(`/api/comments/${id}`, { opId: op(), expectedVersion: update.data.version, body: '<b>Klartext</b>' });
    expect(plain.status).toBe(200); expect(plain.data.bodyDoc).toBeNull();
    expect((await api.post(`/api/tasks/${tid}/comments`, { opId: op(), body: 'x', bodyDoc: descriptionFromText('') })).status).toBe(400);
    expect((await api.post(`/api/tasks/${tid}/comments`, { opId: op(), body: 'x', bodyDoc: { type: 'doc', content: 'invalid' } })).status).toBe(400);
    expect((await api.post(`/api/tasks/${tid}/comments`, { opId: op(), body: 'x', bodyDoc: descriptionFromText('x'.repeat(10001)) })).status).toBe(400);
    expect((await api.post(`/api/tasks/${tid}/comments`, { opId: op(), body: 'x', bodyDoc: { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.org/a.png' } }] } })).status).toBe(400);
  });
});
