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

  it('persists links and checks the reviewed version before skipping, updating or copying', async () => {
    const project = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Migration' })).data.id;
    const url = `/api/projects/${project}/tasks/import`;
    const csv = 'Issue key,Summary,Parent,Inward issue link (Blocks)\nX-1,Review,,X-2\nX-2,Plan,,\nX-3,Check,X-2,';
    const plan = toTaskPlan(parseCsvImport(csv)).plan;
    const send = (tasks: unknown[]) => as(ana).post(url, { opId: op(), source: 'jira', plan: { ...plan, tasks } });
    const created = await send(plan.tasks);
    expect(created.status).toBe(201);
    const [review, design] = created.data.items;
    const links = async (id: string) => (await as(ana).get('/api/tasks/' + id + '/dependencies')).data;
    expect((await links(review.id)).waitsFor).toMatchObject([{ title: 'Plan' }]);
    expect((await links(design.id)).blocks).toMatchObject([{ title: 'Review' }]);
    expect(design.checklistCount).toBe(1);
    expect((await send(plan.tasks)).status).toBe(422);
    const match = async () => (await as(ana).post(url + '/matches', { source: 'jira', ids: ['X-1', 'X-2'] })).data.items;
    const rows = await match();
    const reviewed = plan.tasks.map(t => ({ ...t, match: { ...rows.find((x: { externalId: string }) => x.externalId === t.externalId), action: 'skip' } }));
    expect((await send(reviewed)).data.items).toHaveLength(0);
    expect((await as(ana).get('/api/tasks/' + design.id + '/checklist')).data.items).toHaveLength(1);
    expect((await as(ana).get('/api/projects/' + project + '/table?state=all')).data.items).toHaveLength(2);
    const update = { ...reviewed[0], title: 'Updated', match: { ...reviewed[0]!.match, action: 'update' } };
    const denied = await as(ben).post(url + '/matches', { source: 'jira', ids: ['X-1'] });
    expect(denied.status).toBe(404);
    expect((await send([update, reviewed[1]])).status).toBe(201);
    expect((await match()).find((x: { id: string }) => x.id === review.id).title).toBe('Updated');
    expect((await send(reviewed)).status).toBe(422);
    const copy = { ...reviewed[1], match: { ...reviewed[1]!.match, action: 'copy' } };
    expect((await send([copy])).data.items).toHaveLength(1);
    expect(await match()).toHaveLength(2);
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

  it('rolls back a late insert failure and accepts the same operation exactly once on retry', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const titles = Array.from({ length: 50 }, (_, i) => `Recovery check ${i}`);
    const body = { opId: op(), plan: pastedTasks(titles.join('\n'))!.plan };
    const counter = async () => (await sql`select seq from task_counter where project_id = ${pid}`)[0]?.seq ?? 0;
    const numbers = async () => (await sql`
      select payload->>'number' as n from event
      where scope_id = ${pid} and op_id = ${body.opId} and type = 'task.changed' order by id
    `).map(row => Number(row.n));
    const previous = await counter();
    const count = async () => (await sql`select id from task where project_id = ${pid} and title like 'Recovery check %'`).length;
    await sql.unsafe(`
      create function fail_last_import_row() returns trigger language plpgsql as $$
      begin
        if NEW.title = 'Recovery check 49' then raise exception 'simulated import failure'; end if;
        return NEW;
      end $$;
      create trigger fail_last_import_row before insert on task for each row execute function fail_last_import_row();
    `);
    try {
      expect((await imp(ana, body)).status).toBe(500);
      expect(await count()).toBe(0);
      expect(await counter()).toBe(previous);
      expect(await numbers()).toEqual([]);
    } finally {
      await sql.unsafe('drop trigger fail_last_import_row on task; drop function fail_last_import_row()');
    }
    const retry = await imp(ana, body);
    expect(retry.status).toBe(201);
    expect(retry.data.items.map((t: Task) => t.title)).toEqual(titles);
    expect((await imp(ana, body)).data).toEqual(retry.data);
    expect(await count()).toBe(50);
    const expected = titles.map((_, i) => previous + i + 1);
    expect(retry.data.items.map((t: { number: number }) => t.number)).toEqual(expected);
    expect(await numbers()).toEqual(expected);
    expect(await counter()).toBe(previous + titles.length);
  });

  it('keeps the import workflow scoped to its list and transaction', async () => {
    const projectStatus = (await snap()).statuses[0]!;
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Dedicated workflow' })).data;
    const plan = pastedTasks('First item\nSecond item')!.plan;
    const body = { listId: list.id, statusId: projectStatus.id, plan };
    expect((await imp(ana, body)).status).toBe(201);
    const own = await as(ana).put(`/api/lists/${list.id}/workflow`, { opId: op(), expectedVersion: list.version, own: true });
    expect(own.status).toBe(200);
    expect((await imp(ana, body)).status).toBe(422);
    const statuses: (Status & { listId?: string })[] = (await snap()).statuses;
    const localStatus = statuses.find(s => s.listId === list.id && s.category === 'done')!;
    const result = await imp(ana, { ...body, statusId: localStatus.id });
    expect(result.status).toBe(201);
    expect(result.data.items).toHaveLength(2);
    for (const item of result.data.items) {
      expect(item.statusId).toBe(localStatus.id);
      expect(item.completedAt).toBeTruthy();
    }
  });

  it('protects the project key before waiting on a task insert during import', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    let pending: ReturnType<typeof imp> | undefined;
    // Pause the first insert after workflow resolution. A category change would lock
    // the project first and then wait on the status already held by the import.
    await expect(sql.begin(async (gate) => {
      await gate`lock table task in share mode`;
      pending = imp(ana, { plan: pastedTasks('Lock order one\nLock order two')!.plan });
      await expect.poll(async () => {
        const [row] = await gate`
          select exists (
            select from pg_locks where database = (select oid from pg_database where datname = current_database())
              and relation = 'task'::regclass and mode = 'RowExclusiveLock' and not granted
          ) as waiting`;
        return row?.waiting;
      }, { timeout: 5000 }).toBe(true);
      await gate`select id from project where id = ${pid} for update nowait`;
    })).rejects.toMatchObject({ code: '55P03' });
    expect((await pending)?.status).toBe(201);
  });

  it('updates activity once per title batch and rolls back events when that update fails', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const body = { opId: op(), plan: pastedTasks('Activity first\nActivity second')!.plan };
    const changes = async () => (await sql`select * from test_activity where project_id = ${pid}`).length;
    const events = async () => (await sql`select id from event where op_id = ${body.opId} and type = 'task.changed'`).length;
    await sql.unsafe(`
      create table test_activity(project_id uuid, stamp timestamptz);
      create function audit_test_activity() returns trigger language plpgsql as $$
      begin
        insert into test_activity values (new.id, new.last_activity_at);
        return new;
      end $$;
      create trigger test_activity_update after update of last_activity_at on project
        for each row execute function audit_test_activity();
      alter table test_activity add constraint reject_update check (false);
    `);
    try {
      expect((await imp(ana, body)).status).toBe(500);
      expect(await events()).toBe(0);
      expect((await sql`select id from task where project_id = ${pid} and title like 'Activity %'`).length).toBe(0);
      await sql.unsafe('alter table test_activity drop constraint reject_update');
      const retry = await imp(ana, body);
      expect(retry.status).toBe(201);
      expect((await imp(ana, body)).data).toEqual(retry.data);
      expect(await changes()).toBe(1);
      expect(await events()).toBe(2);
      const bulk = await as(ana).post(`/api/projects/${pid}/tasks/bulk`, { opId: op(), titles: ['Bulk first', 'Bulk second'] });
      expect(bulk.status).toBe(201);
      expect(await changes()).toBe(2);
      expect((await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Single task' })).status).toBe(201);
      expect(await changes()).toBe(3);
    } finally {
      await sql.unsafe('drop trigger test_activity_update on project; drop function audit_test_activity(); drop table test_activity');
    }
  });

  it('preserves area scope, followers, event order and task references for repeated titles', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const api = as(ana);
    const area = await api.post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Restricted', private: true });
    expect(area.status).toBe(201);
    const list = await api.post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Private tasks', areaId: area.data.id });
    expect(list.status).toBe(201);
    const body = { opId: op(), listId: list.data.id, plan: pastedTasks('Repeated\nMiddle\nRepeated')!.plan };
    const result = await imp(ana, body);
    expect(result.status).toBe(201);
    expect((await imp(ana, body)).data).toEqual(result.data);
    const items: Task[] = result.data.items;
    expect(items).toHaveLength(3);
    const rows = await sql`
      select e.task_id, e.scoped, e.area_id, e.meta->>'action' as action, e.payload->>'title' as title,
             f.user_id from event e left join task_follower f on f.task_id = e.task_id
      where e.op_id = ${body.opId} and e.type = 'task.changed' order by e.seq`;
    expect([...rows]).toEqual(items.map(item => ({
      task_id: item.id, scoped: true, area_id: area.data.id, action: 'created', title: item.title, user_id: ana.id,
    })));
    for (const item of items) expect((await as(ben).get(`/api/tasks/${item.id}`)).status).toBe(404);
  });
});
