import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0215: Aufgabe aus Kommentar – ganz oder markiert, eigene Aufgabe oder Unteraufgabe, verknüpft, Antwort-Vorgabe */
dbDescribe('Aufgabe aus Kommentar', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, pid: string, tid: string, cid: string;
  let lea: { cookie: string; id: string }, tom: { cookie: string; id: string };
  const as = (cookie = lea.cookie) => client(app, cookie);
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const s = await setupInstance(app); admin = s.cookie; ws = s.workspaceId;
    lea = await inviteNewUser(app, admin, ws, 'lea@werft.test'); tom = await inviteNewUser(app, admin, ws, 'tom@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Booking' })).data.id;
    await as().post(`/api/projects/${pid}/members`, { opId: op(), userId: tom.id });
    tid = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Impressum anpassen' })).data.id;
    const c = await as(tom.cookie).post(`/api/tasks/${tid}/comments`, { opId: op(), body: `Rückfrage an <@${lea.id}>: Welche Registernummer gilt?\nUnd brauchen wir die USt-Nummer vom SFZ?` });
    expect(c.status, JSON.stringify(c.data)).toBe(201); cid = c.data.id;
  });

  it('ganzer Kommentar → eigene Aufgabe in derselben Liste, Herkunft verknüpft, ohne Zuständige', async () => {
    const r = await as().post(`/api/comments/${cid}/task`, { opId: op(), title: 'Registernummer klären' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const t = r.data.task;
    expect(t.parentId ?? null).toBe(null); expect(t.assigneeIds ?? []).toEqual([]); expect(r.data.reply).toBe(null);
    const src = (await as().get(`/api/tasks/${tid}`)).data;
    expect(t.listId).toBe(src.listId);
    const detail = (await as().get(`/api/tasks/${t.id}`)).data;
    expect(detail.description).toContain('Welche Registernummer gilt?');
    expect(detail.description).toContain('USt-Nummer');
    expect(detail.description).toContain('Aus dem Kommentar von tom');
    expect(detail.description).toContain('„Impressum anpassen“');
    expect(detail.description).not.toContain(lea.id);
    const links = (await as().get(`/api/projects/${pid}/links?kind=comment&id=${cid}`)).data.items;
    expect(links).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'task', id: t.id })]));
    const back = (await as().get(`/api/projects/${pid}/links?kind=task&id=${t.id}`)).data.items;
    expect(back).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'comment', id: cid })]));
  });

  it('markierte Stelle → Unteraufgabe; fremde Markierung wird abgelehnt; mehrere Aufgaben je Kommentar', async () => {
    const r = await as().post(`/api/comments/${cid}/task`, { opId: op(), title: 'USt-Nummer anfragen', quote: 'brauchen wir die USt-Nummer vom SFZ?', mode: 'subtask' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.task.parentId).toBe(tid);
    const d = (await as().get(`/api/tasks/${r.data.task.id}`)).data.description as string;
    expect(d.startsWith('brauchen wir die USt-Nummer vom SFZ?')).toBe(true);
    expect(d).not.toContain('Registernummer');
    // Markierung über eine Erwähnung hinweg (Anzeige „@lea“) passt ebenfalls
    expect((await as().post(`/api/comments/${cid}/task`, { opId: op(), title: 'Mit Erwähnung', quote: 'Rückfrage an @lea: Welche' })).status).toBe(201);
    expect((await as().post(`/api/comments/${cid}/task`, { opId: op(), title: 'Erfunden', quote: 'Das stand nie im Kommentar' })).status).toBe(422);
    // Unteraufgabe einer Unteraufgabe gibt es nicht
    const sub = await as().post(`/api/tasks/${r.data.task.id}/comments`, { opId: op(), body: 'Noch offen' });
    expect((await as().post(`/api/comments/${sub.data.id}/task`, { opId: op(), title: 'Zu tief', mode: 'subtask' })).status).toBe(422);
    const links = (await as().get(`/api/projects/${pid}/links?kind=comment&id=${cid}`)).data.items.filter((x: { kind: string }) => x.kind === 'task');
    expect(links.length).toBeGreaterThanOrEqual(3);
  });

  it('Antwort im Verlauf erwähnt die kommentierende Person; idempotent über die Operations-ID', async () => {
    const opId = op();
    const r = await as().post(`/api/comments/${cid}/task`, { opId, title: 'Mit Antwort', reply: true });
    expect(r.status).toBe(201);
    const key = (await as().get(`/api/projects/${pid}`)).data.key;
    expect(r.data.reply.body).toBe(`<@${tom.id}> Daraus ist eine Aufgabe entstanden: „Mit Antwort“ (${key}-${r.data.task.number}).`);
    const again = await as().post(`/api/comments/${cid}/task`, { opId, title: 'Mit Antwort', reply: true });
    expect(again.data.task.id).toBe(r.data.task.id);
    const notes = (await as(tom.cookie).get('/api/notifications')).data.items;
    expect(notes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'mention', taskId: tid })]));
    // Eigener Kommentar: keine Selbsterwähnung
    const own = await as().post(`/api/tasks/${tid}/comments`, { opId: op(), body: 'Eigene Notiz' });
    const r2 = await as().post(`/api/comments/${own.data.id}/task`, { opId: op(), title: 'Eigenes', reply: true });
    expect(r2.data.reply.body.startsWith('Daraus ist')).toBe(true);
  });

  it('Vorgabe „Im Verlauf antworten“: Instanz → Arbeitsgruppe → Projekt', async () => {
    const d = async () => (await as().get(`/api/projects/${pid}/comment-task`)).data;
    expect(await d()).toEqual({ reply: false, origin: 'standard', inherited: false, inheritedOrigin: 'standard' });
    const limits = (await client(app, admin).get('/api/admin/storage')).data;
    expect((await client(app, admin).put('/api/admin/limits', { opId: op(), expectedVersion: limits.version, limits: { commentTaskReply: true } })).status).toBe(200);
    expect(await d()).toMatchObject({ reply: true, origin: 'instance' });
    expect((await client(app, admin).get('/api/admin/storage')).data.comments).toEqual({ taskReply: true });
    const w = (await client(app, admin).get(`/api/workspaces/${ws}`)).data;
    const wu = await client(app, admin).patch(`/api/workspaces/${ws}`, { opId: op(), expectedVersion: w.version, patch: { commentTaskReply: false } });
    expect(wu.status, JSON.stringify(wu.data)).toBe(200); expect(wu.data.commentTaskReply).toBe(false);
    expect(await d()).toMatchObject({ reply: false, origin: 'workspace', inheritedOrigin: 'workspace' });
    const p = (await as().get(`/api/projects/${pid}`)).data;
    const pu = await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { commentTaskReply: true } });
    expect(pu.status).toBe(200); expect(pu.data.commentTaskReply).toBe(true);
    expect(await d()).toEqual({ reply: true, origin: 'project', inherited: false, inheritedOrigin: 'workspace' });
    const p2 = (await as().get(`/api/projects/${pid}`)).data;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p2.version, patch: { commentTaskReply: null } });
    expect(await d()).toMatchObject({ reply: false, origin: 'workspace' });
  });

  it('Gäste mit Kommentieren dürfen nicht, fremde Kommentare sehen aus wie unbekannte', async () => {
    const inv = (await as().post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@werft.test', access: 'comment', wholeProject: true, areaIds: [] })).data;
    const guest = cookieFrom((await client(app).post(`/api/invitations/${inv.acceptUrl.split('/').pop()}/accept`, { name: 'Gast', password: 'geheim-1234' })).res);
    expect((await client(app, guest).post(`/api/comments/${cid}/task`, { opId: op(), title: 'Gast' })).status).toBe(403);
    expect((await as().post(`/api/comments/${randomUUID()}/task`, { opId: op(), title: 'Nichts' })).status).toBe(404);
  });

  it('Gespräche, Chat und Datei-Rückmeldungen: markierte Stelle und Hinweis an Ort und Stelle', async () => {
    const p = (await as().get(`/api/projects/${pid}`)).data;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['talk', 'files'] } });
    const topic = randomUUID(), post = randomUUID();
    await as().post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Logo', body: 'Wer liefert das Logo?' });
    await as(tom.cookie).post(`/api/topics/${topic}/posts`, { opId: op(), id: post, body: 'Ich frage beim SFZ nach. Außerdem fehlt noch das Impressum.' });
    const r = await as().post(`/api/talk-posts/${post}/task`, { opId: op(), title: 'Impressum ergänzen', quote: 'fehlt noch das Impressum', reply: true });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect((await as().get(`/api/tasks/${r.data.task.id}`)).data.description).toMatch(/^fehlt noch das Impressum\n\n— Aus Thema „Logo“/);
    const detail = (await as().get(`/api/topics/${topic}`)).data;
    expect(JSON.stringify(detail)).toContain(`<@${tom.id}> Daraus ist eine Aufgabe entstanden: „Impressum ergänzen“`);
    expect((await as().post(`/api/talk-posts/${randomUUID()}/task`, { opId: op(), title: 'x' })).status).toBe(404);
    const other = randomUUID();
    await as(tom.cookie).post(`/api/topics/${topic}/posts`, { opId: op(), id: other, body: 'Noch etwas' });
    expect((await as().post(`/api/talk-posts/${other}/task`, { opId: op(), title: 'x', quote: 'Nicht enthalten' })).status).toBe(422);

    const msg = randomUUID();
    await as(tom.cookie).post(`/api/projects/${pid}/chat`, { opId: op(), id: msg, body: 'Kann jemand die Rechnung prüfen?' });
    expect((await as().post(`/api/talk-messages/${msg}/task`, { opId: op(), title: 'Rechnung prüfen', reply: true })).status).toBe(201);
    const chat = (await as().get(`/api/projects/${pid}/chat`)).data.items as { body: string }[];
    expect(chat.some((m) => m.body.includes('Daraus ist eine Aufgabe entstanden: „Rechnung prüfen“'))).toBe(true);

    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: lea.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'text/plain', 'x-file-name': 'Flyer.txt' }, body: new Uint8Array(Buffer.from('Flyer')) });
    const fid = ((await up.json()) as { file: { id: string } }).file.id;
    const fc = randomUUID();
    expect((await as(tom.cookie).post(`/api/files/${fid}/comments`, { opId: op(), id: fc, body: 'Farbe zu blass. Telefonnummer fehlt.' })).status).toBe(201);
    const ft = await as().post(`/api/files/${fid}/comments/${fc}/task`, { opId: op(), title: 'Telefonnummer ergänzen', quote: 'Telefonnummer fehlt', reply: true });
    expect(ft.status, JSON.stringify(ft.data)).toBe(201);
    expect((await as().get(`/api/tasks/${ft.data.task.id}`)).data.description).toContain(':\n\nTelefonnummer fehlt');
    const thread = (await as().get(`/api/files/${fid}/comments`)).data.items as { parentId: string | null; body: string }[];
    expect(thread.some((x) => x.parentId === fc && x.body.startsWith('Daraus ist eine Aufgabe entstanden: „Telefonnummer ergänzen“'))).toBe(true);
  });
});
