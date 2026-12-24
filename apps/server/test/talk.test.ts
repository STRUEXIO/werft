import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P13 „Gespräche“: Themen mit Antworten (neu/gelesen, erledigt, Wiederöffnen durch Antwort), Chat mit
 * Seiten und Ungelesenem, Benachrichtigungsstufen, autorengebundenes Bearbeiten, Reaktionen, „als Aufgabe“, Suche,
 * Projektgrenzen.
 */
dbDescribe('Gespräche', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let cara: { cookie: string; id: string };
  let dora: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const inbox = async (u: { cookie: string }) => (await as(u).get('/api/notifications')).data.items as { kind: string; topicId: string | null; messageId: string | null; title: string }[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    dora = await inviteNewUser(app, admin, ws, 'dora@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
  });

  it('Thema anlegen: alle mit „alles“ werden benachrichtigt, Erwähnte als Erwähnung, Stumme gar nicht; neu/gelesen', async () => {
    await as(cara).put(`/api/projects/${pid}/talk/settings`, { opId: op(), level: 'mute' });
    const id = randomUUID();
    const opId = op();
    const r = await as(ana).post(`/api/projects/${pid}/topics`, { opId, id, title: 'Busfahrt', body: 'Wer fährt mit? <@' + ben.id + '> <@' + cara.id + '>' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ id, title: 'Busfahrt', authorId: ana.id, replyCount: 0 });
    expect((await as(ana).post(`/api/projects/${pid}/topics`, { opId, id, title: 'Busfahrt', body: 'Wer fährt mit? <@' + ben.id + '> <@' + cara.id + '>' })).data.id).toBe(id);
    expect((await inbox(ben))[0]).toMatchObject({ kind: 'mention', topicId: id, title: 'Busfahrt' });
    expect(await inbox(cara)).toEqual([]);
    expect(await inbox(ana)).toEqual([]);
    const list = (await as(ben).get(`/api/projects/${pid}/topics`)).data.items;
    expect(list).toEqual([expect.objectContaining({ id, unread: true })]);
    expect((await as(ana).get(`/api/projects/${pid}/topics`)).data.items[0].unread).toBe(false);
    expect((await as(ben).get(`/api/projects/${pid}/talk`)).data).toMatchObject({ level: 'all', topicsUnread: 1, chatUnread: 0 });
    await as(ben).post(`/api/topics/${id}/read`, { opId: op() });
    expect((await as(ben).get(`/api/projects/${pid}/topics`)).data.items[0].unread).toBe(false);
  });

  it('Antworten: Zähler, „neu“ für die anderen, Erledigt und Wiederöffnen durch eine Antwort', async () => {
    const t = (await as(ana).get(`/api/projects/${pid}/topics`)).data.items[0];
    const p1 = await as(ben).post(`/api/topics/${t.id}/posts`, { opId: op(), id: randomUUID(), body: 'Ich!' });
    expect(p1.status).toBe(201);
    expect((await inbox(ana))[0]).toMatchObject({ kind: 'reply', topicId: t.id });
    const d = (await as(ana).get(`/api/topics/${t.id}`)).data;
    expect(d.posts.map((x: { body: string }) => x.body)).toEqual(['Ich!']);
    expect(d.topic.replyCount).toBe(1);
    expect((await as(ana).get(`/api/projects/${pid}/topics`)).data.items[0].unread).toBe(true);
    const done = await as(cara).patch(`/api/topics/${t.id}`, { opId: op(), expectedVersion: d.topic.version, patch: { resolved: true } });
    expect(done.data).toMatchObject({ resolvedBy: cara.id });
    expect((await as(ana).get(`/api/projects/${pid}/topics`)).data.items).toEqual([]);
    expect((await as(ana).get(`/api/projects/${pid}/topics?state=resolved`)).data.items).toHaveLength(1);
    await as(ana).post(`/api/topics/${t.id}/posts`, { opId: op(), id: randomUUID(), body: 'Doch noch eine Frage' });
    expect((await as(ana).get(`/api/topics/${t.id}`)).data.topic).toMatchObject({ resolvedAt: null, replyCount: 2 });
  });

  it('autorengebunden: Text ändern nur Autorin oder Leitung; löschen ebenso; Versionen', async () => {
    const t = (await as(ana).get(`/api/projects/${pid}/topics`)).data.items[0];
    const post = (await as(ana).get(`/api/topics/${t.id}`)).data.posts.find((x: { authorId: string }) => x.authorId === ben.id);
    expect((await as(cara).patch(`/api/talk-posts/${post.id}`, { opId: op(), expectedVersion: post.version, body: 'gefälscht' })).status).toBe(403);
    expect((await as(ben).patch(`/api/talk-posts/${post.id}`, { opId: op(), expectedVersion: post.version, body: 'Ich fahre mit.' })).data).toMatchObject({ body: 'Ich fahre mit.', editedAt: expect.any(String) });
    expect((await as(ben).patch(`/api/talk-posts/${post.id}`, { opId: op(), expectedVersion: post.version, body: 'alt' })).status).toBe(409);
    // Leitung (Ana) darf fremde Antworten ändern und löschen
    expect((await as(ben).patch(`/api/topics/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { title: 'Neu' } })).status).toBe(403);
    await as(ana).del(`/api/talk-posts/${post.id}`, { opId: op() });
    expect((await as(ana).get(`/api/topics/${t.id}`)).data.topic.replyCount).toBe(1);
  });

  it('Chat: Nachrichten seitenweise, Ungelesenes je Person, gelesen markieren; Erwähnung benachrichtigt', async () => {
    for (let i = 0; i < 5; i++) await as(ana).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: `Nachricht ${i}` });
    const m = await as(ben).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: `Hallo <@${ana.id}>` });
    expect(m.status).toBe(201);
    expect((await inbox(ana))[0]).toMatchObject({ kind: 'mention', messageId: m.data.id, title: 'Projektchat' });
    const page1 = (await as(ana).get(`/api/projects/${pid}/chat?limit=4`)).data;
    expect(page1.items).toHaveLength(4);
    expect(page1.items.at(-1).body).toContain('Hallo');
    const page2 = (await as(ana).get(`/api/projects/${pid}/chat?limit=4&before=${page1.before}`)).data;
    expect(page2.items.map((x: { body: string }) => x.body)).toEqual(['Nachricht 0', 'Nachricht 1']);
    expect(page2.before).toBeNull();
    expect((await as(ana).get(`/api/projects/${pid}/talk`)).data.chatUnread).toBe(1);
    // Wer schreibt, hat bis dahin gelesen
    expect((await as(ben).get(`/api/projects/${pid}/talk`)).data.chatUnread).toBe(0);
    await as(ana).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: 'Danke' });
    expect((await as(ben).get(`/api/projects/${pid}/talk`)).data.chatUnread).toBe(1);
    await as(ben).post(`/api/projects/${pid}/talk/read`, { opId: op() });
    expect((await as(ben).get(`/api/projects/${pid}/talk`)).data.chatUnread).toBe(0);
    // Nur Erwähnungen: kein „neues Thema“
    await as(ben).put(`/api/projects/${pid}/talk/settings`, { opId: op(), level: 'mentions' });
    const before = (await inbox(ben)).length;
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Material', body: 'Liste folgt' });
    expect(await inbox(ben)).toHaveLength(before);
  });

  it('Reaktionen und „als Aufgabe“: Aufgabe mit Herkunft, Nachricht kennt die Aufgabe, kein zweites Mal', async () => {
    const msg = (await as(ana).get(`/api/projects/${pid}/chat`)).data.items.find((x: { body: string }) => x.body.startsWith('Hallo'));
    const re = await as(ben).put(`/api/talk-messages/${msg.id}/reactions`, { opId: op(), emoji: '👍', on: true });
    expect(re.data.reactions).toEqual([{ emoji: '👍', userIds: [ben.id] }]);
    const r = await as(ben).post(`/api/talk-messages/${msg.id}/task`, { opId: op(), title: 'Ana begrüßen' });
    expect(r.status).toBe(201);
    expect(r.data.task).toMatchObject({ title: 'Ana begrüßen' });
    expect(r.data.task.description).toContain('Hallo @');
    expect(r.data.task.description).toContain('Aus Projektchat');
    expect((await as(ana).get(`/api/projects/${pid}/chat`)).data.items.find((x: { id: string }) => x.id === msg.id).taskId).toBe(r.data.task.id);
    expect((await as(ben).post(`/api/talk-messages/${msg.id}/task`, { opId: op(), title: 'nochmal' })).status).toBe(422);
    const topic = (await as(ana).get(`/api/projects/${pid}/topics`)).data.items.find((x: { title: string }) => x.title === 'Busfahrt');
    const t2 = await as(ana).post(`/api/topics/${topic.id}/task`, { opId: op(), title: 'Bus buchen' });
    expect(t2.data.task.description).toContain('Aus Thema „Busfahrt“');
  });

  it('Suche findet Themen nur mit zugeschalteten Gesprächen; Projektgrenzen', async () => {
    expect((await as(ana).get('/api/search?q=Busfahrt')).data.topics).toEqual([]);
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['talk'] } });
    expect((await as(ana).get('/api/search?q=Busfahrt')).data.topics).toEqual([expect.objectContaining({ title: 'Busfahrt', resolved: false })]);
    expect((await as(dora).get('/api/search?q=Busfahrt')).data.topics).toEqual([]);
    const t = (await as(ana).get(`/api/projects/${pid}/topics`)).data.items[0];
    expect((await as(dora).get(`/api/topics/${t.id}`)).status).toBe(404);
    expect((await as(dora).get(`/api/projects/${pid}/chat`)).status).toBe(404);
    expect((await as(dora).post(`/api/topics/${t.id}/posts`, { opId: op(), id: randomUUID(), body: 'x' })).status).toBe(404);
    expect((await as(dora).post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: 'x' })).status).toBe(404);
    // IDs sind über alle Arten eindeutig
    expect((await as(ana).post(`/api/projects/${pid}/chat`, { opId: op(), id: t.id, body: 'x' })).status).toBe(422);
  });

  it('ADR 0250: Kartenangaben – Beteiligte, neue Antworten für mich, Vorschau der jüngsten Antwort mit aufgelöster Erwähnung', async () => {
    const id = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id, title: 'Zeltplan', body: 'Wer schläft wo?' });
    const fresh = (u: { cookie: string }) => as(u).get(`/api/projects/${pid}/topics`).then((r) => (r.data.items as { id: string; participants: string[]; newReplies: number; lastPreview: string | null }[]).find((x) => x.id === id)!);
    expect(await fresh(ben)).toMatchObject({ participants: [ana.id], newReplies: 0, lastPreview: null });
    await as(ben).post(`/api/topics/${id}/posts`, { opId: op(), id: randomUUID(), body: 'Ich nehme Zelt 2' });
    await as(cara).post(`/api/topics/${id}/posts`, { opId: op(), id: randomUUID(), body: `Frag <@${ben.id}>   wegen   Zelt 3` });
    const a = await fresh(ana);
    expect(a.participants).toEqual([cara.id, ben.id, ana.id]);
    expect(a.newReplies).toBe(2);
    expect(a.lastPreview).toMatch(/^Frag @\S+.* wegen Zelt 3$/);
    expect((await fresh(ben)).newReplies).toBe(1);
    await as(ana).post(`/api/topics/${id}/read`, { opId: op() });
    expect((await fresh(ana)).newReplies).toBe(0);
  });
});
