import { beforeAll, expect, it } from 'vitest';
import { addDays, addMonths, nextOccurrence, todayIn } from '@werft/domain';
import { config } from '../src/app/config.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; version: number; dueDate: string | null; startDate: string | null; completedAt: string | null; repeat: unknown; milestone: boolean; position: string; parentId: string | null };

/**
 * Paket P19 „Wiederkehrende Aufgaben und Meilensteine“: Die nächste Aufgabe entsteht beim Erledigen – genau einmal,
 * mit verschobenem Termin, Labels, Zuständigen, Checkliste (offen) und Feldern. Meilensteine sind markierte Aufgaben.
 */
dbDescribe('Wiederholung und Meilensteine', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let statuses: { id: string; category: string }[];
  const today = todayIn(config.timeZone);
  const as = (u: User) => client(app, u.cookie);
  const mk = async (title: string, extra: Record<string, unknown> = {}) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data as Task;
  const patch = async (t: Task, p: Record<string, unknown>) => (await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: p })).data as Task;
  const all = async () => (await as(ana).get(`/api/projects/${pid}/table?state=all&limit=500`)).data.items as Task[];
  const openNamed = async (title: string) => (await all()).filter((x) => x.title === title && !x.completedAt);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Büro' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    statuses = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses;
  });

  it('Erledigen legt die nächste an: Termin + Beginn verschoben, mit Labels, Zuständigen, Checkliste und Feldern', async () => {
    let t = await mk('Wochenbericht', { dueDate: addDays(today, 3), assigneeIds: [ben.id] });
    await mk('Danach');
    t = await patch(t, { startDate: addDays(today, 1), repeat: { unit: 'week', interval: 1, basis: 'due' } });
    expect(t.repeat).toEqual({ unit: 'week', interval: 1, basis: 'due' });
    const label = (await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Routine', color: 'blue' })).data.id;
    await as(ana).patch(`/api/tasks/${t.id}/labels`, { opId: op(), add: [label], remove: [] });
    const item = (await as(ana).post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'Zahlen holen' })).data;
    await as(ana).patch(`/api/checklist/${item.id}`, { opId: op(), expectedVersion: item.version, patch: { done: true } });
    const field = (await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Aufwand', kind: 'number' })).data.id;
    await as(ana).patch(`/api/tasks/${t.id}/fields`, { opId: op(), set: { [field]: 2 } });
    t = (await as(ana).get(`/api/tasks/${t.id}`)).data;
    const done = await patch(t, { completed: true });
    expect(done.completedAt).not.toBeNull();
    expect(done.repeat).toEqual({ unit: 'week', interval: 1, basis: 'due' });
    const [n] = await openNamed('Wochenbericht');
    expect(n).toMatchObject({ dueDate: addDays(today, 10), startDate: addDays(today, 8), repeat: { unit: 'week', interval: 1, basis: 'due' } });
    const full = (await as(ana).get(`/api/tasks/${n!.id}`)).data;
    expect(full).toMatchObject({ assigneeIds: [ben.id], labelIds: [label], fields: { [field]: 2 }, checklistCount: 1, checklistDone: 0, commentCount: 0 });
    // direkt unter der erledigten Aufgabe (vor „Danach“)
    const order = (await as(ana).get(`/api/projects/${pid}/table?state=open`)).data.items.map((x: Task) => x.title);
    expect(order.indexOf('Wochenbericht')).toBeLessThan(order.indexOf('Danach'));
    const act = (await as(ana).get(`/api/projects/${pid}/activity?task=${n!.id}`)).data.items;
    expect(act[0].meta.action).toBe('repeated');
    // Wieder öffnen und erneut erledigen erzeugt keine zweite
    const reopened = await patch(done, { completed: false });
    await patch(reopened, { completed: true });
    expect(await openNamed('Wochenbericht')).toHaveLength(1);
  });

  it('Bezug: verpasste Termine werden übersprungen; „ab Erledigt“ rechnet ab heute; ohne Termin ab heute', async () => {
    let a = await mk('Blumen gießen', { dueDate: addDays(today, -10) });
    a = await patch(a, { repeat: { unit: 'day', interval: 3, basis: 'due' } });
    await patch(a, { completed: true });
    // -10 → -7 → -4 → -1 → +2
    expect((await openNamed('Blumen gießen'))[0]!.dueDate).toBe(addDays(today, 2));
    let b = await mk('Filter wechseln', { dueDate: '2025-01-15' });
    b = await patch(b, { repeat: { unit: 'month', interval: 1, basis: 'done' } });
    await patch(b, { completed: true });
    expect((await openNamed('Filter wechseln'))[0]!.dueDate).toBe(addMonths(today, 1));
    let c = await mk('Backup prüfen');
    c = await patch(c, { repeat: { unit: 'year', interval: 1, basis: 'due' } });
    await patch(c, { completed: true });
    expect((await openNamed('Backup prüfen'))[0]!.dueDate).toBe(addMonths(today, 12));
  });

  it('auch über den Status (Board) und als Unteraufgabe; Prüfung der Regel', async () => {
    let t = await mk('Post holen', { dueDate: today });
    t = await patch(t, { repeat: { unit: 'day', interval: 1, basis: 'due' } });
    const doneStatus = statuses.find((s) => s.category === 'done')!.id;
    await patch(t, { statusId: doneStatus });
    expect((await openNamed('Post holen'))[0]!.dueDate).toBe(addDays(today, 1));
    const parent = await mk('Quartal');
    let sub = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Umsatzsteuer', parentId: parent.id, dueDate: today })).data as Task;
    sub = await patch(sub, { repeat: { unit: 'month', interval: 3, basis: 'due' } });
    await patch(sub, { completed: true });
    const subs = (await as(ana).get(`/api/tasks/${parent.id}/subtasks`)).data.items as Task[];
    expect(subs.filter((x) => !x.completedAt).map((x) => x.dueDate)).toEqual([addMonths(today, 3)]);
    expect((await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: 99, patch: { repeat: { unit: 'week', interval: 0, basis: 'due' } } })).status).toBe(400);
    expect((await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: 99, patch: { repeat: { unit: 'hour', interval: 1, basis: 'due' } } })).status).toBe(400);
  });

  it('Meilensteine: setzen, Verlauf, Tabellenfilter, Abo mit Raute; Duplizieren behält Meilenstein und Wiederholung', async () => {
    let m = await mk('Messe eröffnet', { dueDate: addDays(today, 20) });
    m = await patch(m, { milestone: true });
    expect(m.milestone).toBe(true);
    const act = (await as(ana).get(`/api/projects/${pid}/activity?task=${m.id}`)).data.items;
    expect(act[0].meta.fields).toEqual(['milestone']);
    const only = (await as(ana).get(`/api/projects/${pid}/table?milestone=1`)).data.items.map((x: Task) => x.title);
    expect(only).toEqual(['Messe eröffnet']);
    const feed = (await as(ana).post(`/api/projects/${pid}/calendar-feed`, { opId: op() })).data;
    const ics = await (await app.request(new URL(feed.url).pathname)).text();
    expect(ics).toContain('SUMMARY:◆ Messe eröffnet');
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Büro 2027' })).data.id;
    const items = (await as(ana).get(`/api/projects/${copy}/table?state=open&limit=500`)).data.items as Task[];
    expect(items.find((x) => x.title === 'Messe eröffnet')!.milestone).toBe(true);
    // erledigte Vorgänger der Serie kommen nicht wieder – nur die offene Nachfolgerin
    expect(items.filter((x) => x.title === 'Wochenbericht').map((x) => x.repeat)).toEqual([{ unit: 'week', interval: 1, basis: 'due' }]);
    expect(items.filter((x) => x.title === 'Blumen gießen')).toHaveLength(1);
  });

  it('retains cover metadata across generations; editing/removing older covers keeps successors intact', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const raw = (method: string, url: string, body?: Buffer) => app.request(url, { method, headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', ...(body ? { 'content-type': 'image/png', 'x-file-name': 'Routine.png' } : {}) }, body: body ? new Uint8Array(body) : undefined });
    const uploaded = await (await raw('POST', `/api/projects/${pid}/files?opId=${op()}`, png)).json() as { file: { id: string } };
    const rule = { unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 3, occurrence: 3 } } as const;
    let original = await mk('Bildserie', { dueDate: today });
    original = await patch(original, { repeat: rule, accent: 'teal' });
    const params = () => new URLSearchParams({ opId: op(), fileId: uploaded.file.id, y: '35', ratio: '1.5', alt: 'Routinebild' });
    expect((await raw('PUT', `/api/tasks/${original.id}/cover?${params()}`, png)).status).toBe(200);
    original = (await as(ana).get(`/api/tasks/${original.id}`)).data;
    const complete = { opId: op(), expectedVersion: original.version, patch: { completed: true } };
    expect((await as(ana).patch(`/api/tasks/${original.id}`, complete)).status).toBe(200);
    expect((await as(ana).patch(`/api/tasks/${original.id}`, complete)).status).toBe(200);
    let [next] = await openNamed('Bildserie');
    expect(await openNamed('Bildserie')).toHaveLength(1);
    let full = (await as(ana).get(`/api/tasks/${next!.id}`)).data;
    expect(full).toMatchObject({ repeat: rule, dueDate: nextOccurrence(today, rule), accent: 'teal', cover: { fileId: uploaded.file.id, y: 35, ratio: 1.5, alt: 'Routinebild' } });
    expect((await raw('DELETE', `/api/tasks/${original.id}/cover?opId=${op()}`)).status).toBe(200);
    expect((await raw('GET', `/api/tasks/${full.id}/cover`)).status).toBe(200);
    await patch(full, { completed: true });
    const [third] = await openNamed('Bildserie');
    expect((await raw('PUT', `/api/tasks/${full.id}/cover?${params()}`, png)).status).toBe(200);
    expect((await raw('DELETE', `/api/tasks/${full.id}/cover?opId=${op()}`)).status).toBe(200);
    expect((await raw('GET', `/api/tasks/${third!.id}/cover`)).status).toBe(200);
    expect((await app.request(`/api/tasks/${third!.id}/cover`)).status).toBe(401);
    expect((await as(ana).get(`/api/files/${uploaded.file.id}`)).data.deletedAt).toBeNull();
    await as(ana).del(`/api/files/${uploaded.file.id}`, { opId: op() });
    expect((await raw('GET', `/api/tasks/${third!.id}/cover`)).status).toBe(404);
  });

  it('rejects invalid monthly weekday rules without changing the existing recurrence', async () => {
    const task = await mk('Ungültige Monatsregel');
    for (const repeat of [
      { unit: 'week', interval: 1, basis: 'due', monthWeek: { weekday: 3, occurrence: 3 } },
      { unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 7, occurrence: 3 } },
      { unit: 'month', interval: 1, basis: 'due', monthWeek: { weekday: 3, occurrence: 6 } },
    ]) expect((await as(ana).patch(`/api/tasks/${task.id}`, { opId: op(), expectedVersion: task.version, patch: { repeat } })).status).toBe(400);
    expect((await as(ana).get(`/api/tasks/${task.id}`)).data.repeat).toBeNull();
  });
});
