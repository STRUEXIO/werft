import { beforeAll, expect, it } from 'vitest';
import { parseCsvImport, parseTaskText, pastedTasks, toTaskPlan } from '@werft/domain';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; statusId: string; completedAt: string | null; dueDate: string | null; startDate: string | null; priority: number | null; labelIds: string[]; assigneeIds: string[]; description: string | null; checklistTotal?: number; checklistDone?: number };
type Status = { id: string; name: string; category: string };

/**
 * 0.63 “Multiple tasks at once” (ADR 0057): Insert with query and dialogue “Import tasks...” – status and
 * labels by name, missing new, Completed = category “done”, people only members, guests without new
 * status/labels, undoing only own tasks, repetition with the same opId.
 */
dbDescribe('Importing tasks', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const snap = async () => (await as(ana).get(`/api/projects/${pid}/snapshot`)).data as { statuses: Status[]; labels: { id: string; name: string }[]; lists: { id: string }[] };
  const all = async () => (await as(ana).get(`/api/projects/${pid}/table?state=all`)).data.items as Task[];
  const byTitle = async (t: string) => (await all()).find((x) => x.title === t)!;
  const imp = (u: User, body: Record<string, unknown>) => as(u).post(`/api/projects/${pid}/tasks/import`, { opId: op(), source: 'paste', ...body });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('List: order, new labels, dates as days, checklist, status = first open', async () => {
    const plan = pastedTasks('- Getränke bestellen #Einkauf @15.6.2027\n- Plakat #Werbung\n  [ ] Format A3\n  [x] Logo\n- Helferliste')!.plan;
    const r = await imp(ana, { plan });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ statuses: 0, labels: 2, skipped: 0 });
    expect(r.data.items.map((t: Task) => t.title)).toEqual(['Getränke bestellen', 'Plakat', 'Helferliste']);
    const s = await snap();
    const open = s.statuses.find((x) => x.category === 'open')!;
    const g = await byTitle('Getränke bestellen');
    expect(g).toMatchObject({ statusId: open.id, dueDate: '2027-06-15', completedAt: null });
    expect(g.labelIds).toEqual([s.labels.find((l) => l.name === 'Einkauf')!.id]);
    const checklist = (await as(ana).get(`/api/tasks/${(await byTitle('Plakat')).id}/checklist`)).data;
    const items = (checklist.items ?? checklist) as { text: string; done: boolean }[];
    expect(items.map((i) => [i.text, i.done])).toEqual([
      ['Format A3', false],
      ['Logo', true],
    ]);
    // Second import finds the label again (large/small regardless) instead of double-laying it
    const again = await imp(ana, { plan: pastedTasks('- Eis #einkauf\n- Becher #EINKAUF')!.plan });
    expect(again.data.labels).toBe(0);
    expect((await snap()).labels.filter((l) => l.name.toLowerCase() === 'einkauf')).toHaveLength(1);
  });

  it('Target status and columns from the source: by name, missing new (finished status), ticked off = done', async () => {
    const s0 = await snap();
    const active = s0.statuses.find((x) => x.category === 'active')!;
    const r1 = await imp(ana, { plan: pastedTasks('Zelt\nBühne')!.plan, statusId: active.id });
    expect(r1.data.items.every((t: Task) => t.statusId === active.id)).toBe(true);

    const parsed = parseTaskText('## IN ARBEIT\n- Strom\n## Abnahme\n- Licht\n- Ton\n## Abgerechnet\n[x] Kasse\n## Später\n[x] Plakate hängen');
    const r = await imp(ana, { plan: parsed.plan, useSourceColumns: true, source: 'text' });
    expect(r.status).toBe(201);
    // “Approval” open; “Counced” contains only checked-off tasks → Completed status; “Later” as well
    expect(r.data.statuses).toBe(3);
    const s = await snap();
    const names = s.statuses.map((x) => [x.name, x.category]);
    expect(names).toContainEqual(['Abnahme', 'open']);
    expect(names).toContainEqual(['Abgerechnet', 'active']);
    // “Approval” is before the first completed status
    const idx = (n: string) => s.statuses.findIndex((x) => x.name === n);
    expect(idx('Abnahme')).toBeLessThan(idx('Erledigt'));
    expect((await byTitle('Strom')).statusId).toBe(active.id);
    expect((await byTitle('Kasse')).statusId).toBe(s.statuses.find((x) => x.name === 'Abgerechnet')!.id);
    expect((await byTitle('Plakate hängen')).completedAt).not.toBeNull();
    // The status is at the back
    expect(s.statuses.filter(x => x.category === 'done')).toHaveLength(1);
    // Unchecked in an existing open status → first completed status
    const r2 = await imp(ana, { plan: parseTaskText('## Abnahme\n[x] Abgenommen\n- Noch offen').plan, useSourceColumns: true, source: 'text' });
    expect(r2.data.statuses).toBe(0);
    const done = s.statuses.find((x) => x.category === 'done')!;
    expect((await byTitle('Abgenommen')).statusId).toBe(s.statuses.find(x => x.name === 'Abnahme')!.id);
    expect((await byTitle('Abgenommen')).completedAt).not.toBeNull();
    expect((await byTitle('Noch offen')).statusId).toBe(s.statuses.find((x) => x.name === 'Abnahme')!.id);
  });

  it('New status with completed name will be completed category at the end', async () => {
    const r = await imp(ana, { plan: parseTaskText('## Fertig\n[x] Abbau\n## Offen\n- Müll').plan, useSourceColumns: true, source: 'text' });
    expect(r.status).toBe(201);
    const s = await snap();
    expect(s.statuses.find(x => x.name === 'Fertig')).toMatchObject({ category: 'active' });
    expect((await byTitle('Abbau')).statusId).toBe(s.statuses.find(x => x.name === 'Fertig')!.id);
    expect((await byTitle('Abbau')).completedAt).not.toBeNull();
  });

  it('Table: priority, start, people only members, rest as name in the description, notification to responsible persons', async () => {
    const outsider = await inviteNewUser(app, (await setupCookie()).cookie, ws, 'carl@werft.test');
    const parsed = toTaskPlan(parseCsvImport('Titel;Zuständig;Priorität;Start;Fällig\nZelt aufbauen;Ben;dringend;1.7.2027;3.7.2027\nKassensturz;Carl;;;\n'));
    const key = (n: string) => parsed.plan.members.find((m) => m.name === n)!.key;
    const r = await imp(ana, { plan: parsed.plan, source: 'csv', memberMap: { [key('Ben')]: ben.id, [key('Carl')]: outsider.id } });
    expect(r.status).toBe(201);
    expect(await byTitle('Zelt aufbauen')).toMatchObject({ priority: 1, startDate: '2027-07-01', dueDate: '2027-07-03', assigneeIds: [ben.id] });
    const kasse = await byTitle('Kassensturz');
    expect(kasse.assigneeIds).toEqual([]);
    const detail = (await as(ana).get(`/api/tasks/${kasse.id}`)).data;
    expect((detail.task ?? detail).description).toContain('Carl');
    const notes = (await as(ben).get('/api/notifications')).data.items as { title: string }[];
    expect(notes.map((n) => n.title)).toContain('Zelt aufbauen');
  });

  it('Undoing only archives own tasks; repetition of the same opId does not double', async () => {
    const opId = op();
    const plan = pastedTasks('Weg eins\nWeg zwei')!.plan;
    const r = await as(ana).post(`/api/projects/${pid}/tasks/import`, { opId, source: 'paste', plan });
    const again = await as(ana).post(`/api/projects/${pid}/tasks/import`, { opId, source: 'paste', plan });
    expect(again.data.items.map((t: Task) => t.id)).toEqual(r.data.items.map((t: Task) => t.id));
    expect((await all()).filter((t) => t.title.startsWith('Weg'))).toHaveLength(2);
    const bens = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Von Ben' })).data;
    const u = await as(ana).post(`/api/projects/${pid}/tasks/import/undo`, { opId: op(), taskIds: [...r.data.items.map((t: Task) => t.id), bens.id] });
    expect(u.data.archived).toBe(2);
    const titles = (await all()).map((t) => t.title);
    expect(titles).not.toContain('Weg eins');
    expect(titles).toContain('Von Ben');
  });

  it('Boundaries: another projects 404, unknown status 422, more than 200 tasks and unkncustom fields 400', async () => {
    const plan = pastedTasks('A\nB')!.plan;
    const other = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fremd' })).data.id;
    expect((await as(ana).post(`/api/projects/${other}/tasks/import`, { opId: op(), source: 'paste', plan })).status).toBe(404);
    expect((await imp(ana, { plan, statusId: '00000000-0000-4000-8000-000000000000' })).status).toBe(422);
    const big = pastedTasks(Array.from({ length: 201 }, (_, i) => `Aufgabe ${i + 1}`).join('\n'))!.plan;
    expect((await imp(ana, { plan: big })).status).toBe(400);
    expect((await imp(ana, { plan, repeat: 'x' })).status).toBe(400);
  });

  it('Guests with editing: tasks yes, but no new statuses or labels; no undoing', async () => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Gast', password: 'geheim-1234' });
    const gina = { cookie: cookieFrom(acc.res), id: '' };
    const before = await snap();
    const r = await imp(gina, { plan: parseTaskText('## Neu für Gäste\n- Gast eins #Gastlabel #Einkauf\n- Gast zwei').plan, useSourceColumns: true, source: 'text' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ statuses: 0, labels: 0, skipped: 1 });
    const after = await snap();
    expect(after.statuses.length).toBe(before.statuses.length);
    expect(after.labels.length).toBe(before.labels.length);
    expect((await byTitle('Gast eins')).labelIds).toEqual([after.labels.find((l) => l.name === 'Einkauf')!.id]);
    expect((await as(gina).post(`/api/projects/${pid}/tasks/import/undo`, { opId: op(), taskIds: r.data.items.map((t: Task) => t.id) })).status).toBe(403);
  });

  async function setupCookie() {
    const r = await client(app).post('/api/auth/sign-in/email', { email: 'admin@werft.test', password: 'geheim-1234' });
    return { cookie: cookieFrom(r.res) };
  }

  it('shows pasted deadlines in the calendar for another project member', async () => {
    const plan = pastedTasks('Demo prüfen bis 31.12.2026\nPilot planen bis 07.01.2027')!.plan;
    expect((await imp(ana, { plan })).status).toBe(201);
    const result = await as(ben).get(`/api/projects/${pid}/calendar?from=2026-12-31&to=2027-01-07`);
    expect(result.status).toBe(200);
    expect(result.data.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Demo prüfen', dueDate: '2026-12-31' }),
      expect.objectContaining({ title: 'Pilot planen', dueDate: '2027-01-07' }),
    ]));
  });
});
