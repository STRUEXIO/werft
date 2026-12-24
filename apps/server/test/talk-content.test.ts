import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Formatierte Gespräche und geschützte Medien', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string;
  let owner: { cookie: string; id: string }, member: { cookie: string; id: string };
  const as = (u = owner) => client(app, u.cookie);
  const upload = async (u = owner, project = pid, mime = 'image/png', token = op()) => {
    const r = await app.request(`/api/projects/${project}/talk-attachments?opId=${token}`, { method: 'POST', headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': 'Bild.png', 'content-type': mime }, body: 'testimage' });
    return { status: r.status, data: await r.json() as any };
  };
  const get = (id: string, u = owner, tail = '') => app.request(`/api/talk-attachments/${id}${tail}`, { headers: { cookie: u.cookie } });
  const doc = (id: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Plan ', marks: [{ type: 'bold' }] }, { type: 'mention', attrs: { id: member.id } }, { type: 'text', text: ' Website', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] }] }, { type: 'image', attrs: { src: `/api/talk-attachments/${id}?inline=1`, alt: 'Entwurf' } }] });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId;
    owner = await inviteNewUser(app, setup.cookie, ws, 'mara@werft.test'); member = await inviteNewUser(app, setup.cookie, ws, 'jan@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Gespräche' })).data.id;
    await as().post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id });
  });
  it('privater Upload, idempotentes Senden, Formatierung, echte Erwähnung und Anhänge', async () => {
    const token = op(), a = await upload(owner, pid, 'image/png', token); expect(a.status).toBe(201);
    expect((await upload(owner, pid, 'image/png', token)).data.id).toBe(a.data.id);
    expect((await get(a.data.id, member)).status).toBe(404);
    const input = { opId: op(), id: randomUUID(), title: 'Bauplan', body: 'ignorierter Klartext', bodyDoc: doc(a.data.id), attachmentIds: [a.data.id] };
    const t = await as().post(`/api/projects/${pid}/topics`, input); expect(t.status).toBe(201);
    expect(t.data.body).toContain(`<@${member.id}>`); expect(t.data.bodyDoc).toEqual(input.bodyDoc); expect(t.data.attachments).toHaveLength(1);
    expect((await as().post(`/api/projects/${pid}/topics`, input)).data.id).toBe(t.data.id);
    expect((await get(a.data.id, member, '?inline=1')).headers.get('content-type')).toBe('image/png');
    expect((await as(member).get('/api/notifications')).data.items.some((n: any) => n.kind === 'mention' && n.topicId === t.data.id)).toBe(true);
    const derived = await as().post(`/api/topics/${t.data.id}/task`, { opId: op(), title: 'Plan umsetzen' });
    expect(derived.status).toBe(201); expect(derived.data.task.description).toContain('https://example.org');
    const p = await upload(member); const post = await as(member).post(`/api/topics/${t.data.id}/posts`, { opId: op(), id: randomUUID(), body: '', bodyDoc: doc(p.data.id), attachmentIds: [p.data.id] });
    expect(post.status).toBe(201); expect(post.data.bodyDoc).toEqual(doc(p.data.id));
    await as().del(`/api/topics/${t.data.id}`, { opId: op() });
    expect((await get(a.data.id, member)).status).toBe(404); expect((await get(p.data.id, member)).status).toBe(404);
  });
  it('keine fremden Entwürfe, fremden Projekte oder fremden Bildquellen übernehmen', async () => {
    const a = await upload();
    const input = { opId: op(), id: randomUUID(), body: '', attachmentIds: [a.data.id] };
    expect((await as(member).post(`/api/projects/${pid}/chat`, input)).status).toBe(404);
    const other = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes Projekt' })).data.id;
    expect((await as().post(`/api/projects/${other}/chat`, { ...input, opId: op() })).status).toBe(404);
    const d = doc(a.data.id); d.content[1]!.attrs!.src = 'https://example.org/tracker.png';
    expect((await as().post(`/api/projects/${pid}/topics`, { ...input, opId: op(), title: 'Falsch', bodyDoc: d })).status).toBe(400);
    expect((await as().post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Falsch', body: '', bodyDoc: doc(a.data.id) })).status).toBe(422);
    expect((await as().post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: '' })).status).toBe(422);
  });
  it('Datei allein im Chat, Bereiche nach Verschieben und entfernte Anhänge bleiben geschützt', async () => {
    const a = await upload(owner, pid, 'text/html');
    const m = await as().post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: '', attachmentIds: [a.data.id] }); expect(m.status).toBe(201);
    const file = await get(a.data.id, member, '?inline=1'); expect(file.headers.get('content-type')).toBe('application/octet-stream'); expect(file.headers.get('content-security-policy')).toContain('sandbox');
    expect((await as().patch(`/api/talk-messages/${m.data.id}`, { opId: op(), expectedVersion: 1, body: 'Link https://example.org', attachmentIds: [] })).status).toBe(200);
    expect((await get(a.data.id, member)).status).toBe(404);
    const image = await upload(); const t = await as().post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Geschützt', body: 'Plan', attachmentIds: [image.data.id] });
    const area = (await as().post(`/api/projects/${pid}/areas`, { opId: op(), id: randomUUID(), name: 'Kernteam' })).data;
    await as().patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    await as().put(`/api/topics/${t.data.id}/area`, { opId: op(), areaId: area.id });
    expect((await get(image.data.id, member)).status).toBe(404); expect((await get(image.data.id)).status).toBe(200);
  });
});
