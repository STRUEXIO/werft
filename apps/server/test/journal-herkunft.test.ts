import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0216: Herkunft von Journaleinträgen – Anzeige, Filter, Gastlink ohne Kommentartext */
dbDescribe('Herkunft im Projektjournal', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, key: string, task: { id: string; number: number }, cid: string;
  let lea: { cookie: string; id: string };
  const as = () => client(app, lea.cookie);
  const entry = async (title: string, source?: { kind: string; id: string }) => {
    const r = await as().post(`/api/projects/${pid}/journal`, { opId: op(), id: randomUUID(), title, kind: 'update', occurredOn: '2026-11-20', areaId: null, body: 'Text', bodyDoc: null, attachmentIds: [], ...(source ? { source } : {}) });
    expect(r.status, JSON.stringify(r.data)).toBe(201); return r.data;
  };
  const titles = (items: { title: string }[]) => items.map((x) => x.title).sort();
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const s = await setupInstance(app);
    lea = await inviteNewUser(app, s.cookie, s.workspaceId, 'lea@werft.test');
    pid = (await as().post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Herkunft' })).data.id;
    const p = (await as().get(`/api/projects/${pid}`)).data; key = p.key;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['journal', 'talk'] } });
    task = (await as().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Impressum anpassen' })).data;
    cid = (await as().post(`/api/tasks/${task.id}/comments`, { opId: op(), body: 'Vertraulicher Kommentartext' })).data.id;
    const topic = randomUUID();
    await as().post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Push', body: 'Frage' });
    await entry('Aus Aufgabe', { kind: 'task', id: task.id });
    await entry('Aus Kommentar', { kind: 'comment', id: cid });
    await entry('Aus Thema', { kind: 'topic', id: topic });
    const plain = await entry('Ohne Herkunft');
    // nachträglich verknüpft ist keine Herkunft
    expect((await as().put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'journal', id: plain.id }, to: { kind: 'task', id: task.id }, on: true })).status).toBeLessThan(300);
  });

  it('Liste liefert die Herkunft als Beziehung „origin“, getrennt von einfachen Verknüpfungen', async () => {
    const items = (await as().get(`/api/projects/${pid}/journal`)).data.items as { title: string; links: { kind: string; relation?: string | null }[] }[];
    expect(items.find((x) => x.title === 'Aus Aufgabe')!.links).toEqual([expect.objectContaining({ kind: 'task', relation: 'origin' })]);
    expect(items.find((x) => x.title === 'Aus Kommentar')!.links).toEqual([expect.objectContaining({ kind: 'comment', relation: 'origin', taskTitle: 'Impressum anpassen' })]);
    expect(items.find((x) => x.title === 'Ohne Herkunft')!.links.every((l) => l.relation !== 'origin')).toBe(true);
  });

  it('Filter „Herkunft“: Art oder ohne', async () => {
    const f = async (origin: string) => titles((await as().get(`/api/projects/${pid}/journal?origin=${origin}`)).data.items);
    expect(await f('task')).toEqual(['Aus Aufgabe']);
    expect(await f('comment')).toEqual(['Aus Kommentar']);
    expect(await f('topic')).toEqual(['Aus Thema']);
    expect(await f('none')).toEqual(['Ohne Herkunft']);
    expect((await as().get(`/api/projects/${pid}/journal?origin=quatsch`)).status).toBe(400);
    const html = (await as().get(`/api/projects/${pid}/journal/export?format=html`)).data.html as string;
    expect(html).toContain('Aus Aufgabe Impressum anpassen');
    expect(html).toContain('Aus Kommentar zu „Impressum anpassen“');
  });

  it('Gastlink: Herkunft mit Art und Schlüssel, Kommentar nur über die Aufgabe; Filter nur mit Verknüpfungen', async () => {
    const l = (await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'journal', targetId: pid, journalScope: { links: true } })).data;
    const path = `/api${new URL(l.url).pathname}`;
    const page = (await client(app).get(`${path}/journal`)).data;
    const by = (t: string) => page.items.find((x: { title: string }) => x.title === t);
    expect(by('Aus Aufgabe').origin).toEqual({ kind: 'task', title: 'Impressum anpassen', done: false, key: `${key}-${task.number}` });
    expect(by('Aus Kommentar').origin).toEqual({ kind: 'comment', title: 'Impressum anpassen', taskTitle: 'Impressum anpassen', done: false });
    expect(by('Ohne Herkunft').origin).toBe(null);
    expect(by('Ohne Herkunft').links).toEqual([expect.objectContaining({ kind: 'task', key: `${key}-${task.number}` })]);
    expect(JSON.stringify(page)).not.toContain('Vertraulicher Kommentartext');
    expect(titles((await client(app).get(`${path}/journal?origin=task`)).data.items)).toEqual(['Aus Aufgabe']);
    const off = (await as().post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'journal', targetId: pid })).data;
    const offPage = (await client(app).get(`/api${new URL(off.url).pathname}/journal?origin=task`)).data;
    expect(offPage.items).toHaveLength(4);
    expect(offPage.items[0].origin).toBeUndefined();
  });
});
