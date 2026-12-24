import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Zitate im Aufgabenprotokoll', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, pid: string, tid: string, contactId: string;
  let member: Awaited<ReturnType<typeof inviteNewUser>>;
  const a = () => client(app, admin);
  const quote = (extra = {}) => ({ contactId: null, name: '', occurredOn: '2026-11-16', origin: 'E-Mail', note: '', attachmentIds: [], ...extra });
  const input = (q = quote(), body = 'Originaltext') => ({ opId: op(), body, protocol: { kind: 'quote', expectation: '', result: '', status: 'pending', quote: q } });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    member = await inviteNewUser(app, admin, ws, 'quelle@werft.test');
    pid = (await a().post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Zitate' })).data.id;
    await a().post('/api/projects/' + pid + '/members', { opId: op(), userId: member.id });
    tid = (await a().post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Newsletter' })).data.id;
    contactId = randomUUID();
    expect((await a().post('/api/projects/' + pid + '/people', { opId: op(), id: contactId, name: 'Testkontakt Beispiel', email: 'quelle@werft.test', note: 'Vertrauliche Kontaktnotiz', phone: '+4912345' })).status).toBe(201);
  });
  it('ordnet nur berechtigte Kontakte zu und veröffentlicht ausschließlich den ausdrücklich übernommenen Namen', async () => {
    const r = await a().post('/api/tasks/' + tid + '/comments', input(quote({ contactId, name: 'Falscher Name', note: 'Einordnung' })));
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.protocol.quote.name).toBe('Testkontakt Beispiel');
    expect(JSON.stringify(r.data)).not.toContain('Vertrauliche'); expect(JSON.stringify(r.data)).not.toContain('quelle@werft.test');
    expect((await client(app, member.cookie).post('/api/tasks/' + tid + '/comments', input(quote({ contactId })))).status).toBe(403);
    const foreignPid = (await a().post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Anderes Projekt' })).data.id;
    const foreignId = randomUUID(); await a().post('/api/projects/' + foreignPid + '/people', { opId: op(), id: foreignId, name: 'Nicht hier' });
    expect((await a().post('/api/tasks/' + tid + '/comments', input(quote({ contactId: foreignId })))).status).toBe(404);
    expect((await client(app, member.cookie).post('/api/tasks/' + tid + '/comments', input(quote({ name: 'Freie Quelle' })))).status).toBe(201);
    const changed = await a().patch('/api/comments/' + r.data.id, { ...input(r.data.protocol.quote, 'Original ergänzt'), expectedVersion: 1 });
    expect(changed.status).toBe(200); expect(changed.data.protocol.quote.contactId).toBe(contactId);
    expect((await a().patch('/api/comments/' + r.data.id, { ...input(r.data.protocol.quote), expectedVersion: 1 })).status).toBe(409);
    expect((await a().get('/api/tasks/' + tid + '/comments?kind=quote&search=Testkontakt')).data.items.map((x: { id: string }) => x.id)).toContain(r.data.id);
  });
  it('zitiert ohne Erwähnungsnachricht; nur eigene Einordnung löst eine ausdrückliche Erwähnung aus', async () => {
    const create = await a().post('/api/tasks/' + tid + '/comments', input(quote({ contactId }), 'Zitiert: <@' + member.id + '>'));
    expect(create.status).toBe(201);
    expect((await client(app, member.cookie).get('/api/notifications')).data.items.filter((x: { kind: string }) => x.kind === 'mention')).toHaveLength(0);
    const noteDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: member.id } }, { type: 'text', text: ' bitte prüfen', marks: [{ type: 'bold' }] }] }] };
    const r = await a().post('/api/tasks/' + tid + '/comments', input(quote({ noteDoc })));
    expect(r.status).toBe(201); expect(r.data.protocol.quote.note).toContain(member.id);
    expect((await client(app, member.cookie).get('/api/notifications')).data.items.some((x: { kind: string }) => x.kind === 'mention')).toBe(true);
  });
  it('Belege gehören zur Aufgabe; die Quellenauswahl öffnet keine fremden Dateien', async () => {
    const r = await app.request('/api/tasks/' + tid + '/attachments?opId=' + op(), { method: 'POST', headers: { cookie: admin, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': 'Originalmail.eml', 'content-type': 'message/rfc822' }, body: 'From: quelle@example.test\r\nSubject: Newsletter\r\n\r\nBitte prüfen.' });
    expect(r.status).toBe(201); const attachment = await r.json() as { id: string };
    const created = await a().post('/api/tasks/' + tid + '/comments', input(quote({ attachmentIds: [attachment.id] })));
    expect(created.status).toBe(201);
    expect((await a().post('/api/tasks/' + tid + '/comments', input(quote({ attachmentIds: [randomUUID()] })))).status).toBe(422);
    expect((await a().post('/api/tasks/' + tid + '/comments', { ...input(), protocol: { ...input().protocol, kind: 'comment' } })).status).toBe(400);
    expect((await a().post('/api/tasks/' + tid + '/comments', input(quote({ occurredOn: 'kein Datum' })))).status).toBe(400);
  });
});
