import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Briefing „Arbeitsfreude“ Etappe C4: Ergebnis eines Themas festhalten (AF24) – Rechte, Verlauf, Bezug auf eine
 * Antwort samt „seitdem bearbeitet“; Benachrichtigungen kennen den aktuellen Zustand der Aufgabe (AF25).
 */
dbDescribe('Ergebnisse und direkte Hinweisaktionen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cara: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
  });

  it('Ergebnis: Leitung und Autor dürfen, andere nicht; Verlauf; Antwort als Ergebnis; zurücknehmen', async () => {
    const topic = randomUUID();
    await as(ben).post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Standgröße', body: 'Wie groß?' });
    const post = randomUUID();
    const p = (await as(cara).post(`/api/topics/${topic}/posts`, { opId: op(), id: post, body: '20 qm reichen.' })).data;

    expect((await as(cara).put(`/api/topics/${topic}/result`, { opId: op(), text: 'x' })).status).toBe(403);
    expect((await as(ben).put(`/api/topics/${topic}/result`, { opId: op(), text: '  ' })).status).toBe(422);
    const r1 = await as(ben).put(`/api/topics/${topic}/result`, { opId: op(), postId: post });
    expect(r1.status).toBe(200);
    expect(r1.data.result).toMatchObject({ text: '20 qm reichen.', postId: post, setBy: ben.id, postEdited: false });
    expect((await as(ana).put(`/api/topics/${topic}/result`, { opId: op(), postId: randomUUID() })).status).toBe(404);

    // Antwort später bearbeitet → Ergebnis bleibt, markiert „seitdem bearbeitet“
    await as(cara).patch(`/api/talk-posts/${post}`, { opId: op(), expectedVersion: p.version, body: '30 qm.' });
    let d = (await as(ana).get(`/api/topics/${topic}`)).data;
    expect(d.topic.result).toMatchObject({ text: '20 qm reichen.', postEdited: true });

    // Leitung ändert; Verlauf neueste zuerst
    await as(ana).put(`/api/topics/${topic}/result`, { opId: op(), text: '30 qm, Ecke Halle 2.' });
    d = (await as(ben).get(`/api/topics/${topic}`)).data;
    expect(d.topic.result.text).toBe('30 qm, Ecke Halle 2.');
    expect(d.results.map((x: { text: string }) => x.text)).toEqual(['30 qm, Ecke Halle 2.', '20 qm reichen.']);
    expect((await as(cara).get(`/api/projects/${pid}/topics`)).data.items[0].result.text).toBe('30 qm, Ecke Halle 2.');

    // zurücknehmen: aktuelles weg, Verlauf bleibt
    expect((await as(cara).del(`/api/topics/${topic}/result`, { opId: op() })).status).toBe(403);
    const c = await as(ben).del(`/api/topics/${topic}/result`, { opId: op() });
    expect(c.status).toBe(200);
    expect(c.data.result).toBeNull();
    d = (await as(ana).get(`/api/topics/${topic}`)).data;
    expect(d.results).toHaveLength(3);
    expect(d.results[0].cleared).toBe(true);
  });

  it('Hinweise kennen den Zustand der Aufgabe jetzt', async () => {
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom bestellen' })).data;
    await as(ana).patch(`/api/tasks/${t.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
    const state = async () => ((await as(ben).get('/api/notifications')).data.items as { taskId: string | null; task: unknown }[]).find((n) => n.taskId === t.id)!.task;
    expect(await state()).toEqual({ open: true, canComplete: true });
    const cur = (await as(ana).get(`/api/tasks/${t.id}`)).data;
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: cur.version, patch: { completed: true } });
    expect(await state()).toEqual({ open: false, canComplete: false });
  });
});
