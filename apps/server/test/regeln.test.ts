import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Run = { state: string; reason: string; effects: string[] };

/**
 * Automationen (G02, ADR 0066): die acht internen Rezepte auf einer Engine – Anlass im Fachdienst, Ausführung als
 * Auftrag im Namen der Leitung, einmalige Wirkung, verständliche Gründe, Vorschau ohne Schreibwirkung, Rechteentzug,
 * Kettenlimit, Duplizieren pausiert.
 */
dbDescribe('Automationen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cleo: User;
  let gast: User;
  let pid: string;
  let technik: string;
  let ready: string;
  let listId: string;
  const as = (u: User) => client(app, u.cookie);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* alle */
    }
  };
  const rule = async (recipe: string, name: string, params: object, state = 'active') => {
    const r = await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe, name, params, state });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data as { id: string; version: number };
  };
  const runsOf = async (id: string) => (await as(ana).get(`/api/automations/${id}/runs`)).data.items as Run[];
  const tasks = async () => (await as(ana).get(`/api/projects/${pid}/tasks?state=all`)).data.items as { id: string; title: string; statusId: string; dueDate: string | null; assigneeIds: string[]; version: number }[];
  const task = async (title: string) => (await tasks()).find((t) => t.title === title)!;
  const links = async (kind: string, id: string) => (await as(ana).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as { kind: string; id: string; relation: string | null; title: string }[];
  const upload = (u: User, url: string, name: string, body: string) =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cleo = await inviteNewUser(app, admin, ws, 'cleo@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake', 'docs', 'files'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: cleo.id });
    technik = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: technik, name: 'Technik' });
    ready = (await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Bereit', category: 'open' })).data.id;
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    listId = snap.lists[0].id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gerd Gast', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gast = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('nur die Leitung verwaltet Regeln; Gäste sehen weder Regeln noch Knöpfe', async () => {
    expect((await as(ben).get(`/api/projects/${pid}/automations`)).status).toBe(403);
    expect((await as(gast).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A03', name: 'x', params: { label: 'x', title: 'x', checklist: [] } })).status).toBe(403);
    expect((await as(gast).get(`/api/projects/${pid}/automations/manual`)).data.items).toEqual([]);
    const bad = await as(ana).post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A04', name: 'leer', params: {} });
    expect(bad.status).toBe(422);
  });

  it('A01 Anfrage sortieren: passendes Formular → Bereich und Zuständige; sonst Grund im Protokoll', async () => {
    const fid = randomUUID();
    const f = await as(ana).post(`/api/projects/${pid}/forms`, {
      opId: op(),
      id: fid,
      title: 'Anfrage',
      fields: [
        { key: 'thema', label: 'Thema', kind: 'choice', required: true, options: ['Robotik', 'Kunst'] },
        { key: 'betreff', label: 'Betreff', kind: 'text', required: true, role: 'subject' },
      ],
    });
    await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    const r = await rule('A01', 'Robotik zur Technik', { source: 'form', formId: fid, field: 'thema', equals: 'Robotik', areaId: technik, assigneeId: ben.id });
    // Vorschau ohne Beispiel → verständlich
    const pv0 = (await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A01', params: { source: 'form', field: 'thema', equals: 'Robotik', areaId: technik } })).data;
    expect(pv0.wouldRun).toBe(false);
    await client(app).post(`/api/f/${f.data.token}`, { submissionId: randomUUID(), answers: { thema: 'Robotik', betreff: 'Roboter bauen' } });
    await client(app).post(`/api/f/${f.data.token}`, { submissionId: randomUUID(), answers: { thema: 'Kunst', betreff: 'Malen' } });
    await drain();
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { subject: string; areaId: string | null; assigneeId: string | null }[];
    expect(items.find((x) => x.subject === 'Roboter bauen')).toMatchObject({ areaId: technik, assigneeId: ben.id });
    expect(items.find((x) => x.subject === 'Malen')).toMatchObject({ areaId: null, assigneeId: null });
    const runs = await runsOf(r.id);
    expect(runs.map((x) => x.state).sort()).toEqual(['done', 'skipped']);
    expect(runs.find((x) => x.state === 'skipped')!.reason).toContain('Antwort „thema“ ist nicht „Robotik“');
    expect(runs.find((x) => x.state === 'done')!.effects[0]).toContain('Bereich „Technik“');
    // Vorschau: was die Regel mit dem jüngsten Vorgang täte – ohne zu schreiben
    const pv = (await as(ana).post(`/api/projects/${pid}/automations/preview`, { recipe: 'A01', params: { source: 'form', subjectContains: 'Malen', areaId: technik } })).data;
    expect(pv).toMatchObject({ wouldRun: true, effects: ['Bereich „Technik“ setzen'] });
    expect((await as(ana).get(`/api/projects/${pid}/intake`)).data.items.find((x: { subject: string }) => x.subject === 'Malen').areaId).toBeNull();
    await as(ana).patch(`/api/automations/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { state: 'paused' } });
  });

  it('A03 Knopf: Doppelklick legt ein Paket an; „einmal“ verhindert ein zweites', async () => {
    const r = await rule('A03', 'Durchführung vorbereiten', { label: 'Durchführung vorbereiten', title: 'Material und Raum prüfen', checklist: ['Beamer', 'Stühle'], assignTo: { kind: 'actor' }, dueInWorkdays: 2 });
    const manual = (await as(ben).get(`/api/projects/${pid}/automations/manual`)).data.items;
    expect(manual).toEqual([{ id: r.id, label: 'Durchführung vorbereiten', trigger: 'manual.project' }]);
    const opId = op();
    const a = (await as(ben).post(`/api/automations/${r.id}/run`, { opId })).data;
    const b = (await as(ben).post(`/api/automations/${r.id}/run`, { opId })).data;
    expect(a.state).toBe('done');
    expect(b.state).toBe('done');
    const created = (await tasks()).filter((t) => t.title === 'Material und Raum prüfen');
    expect(created).toHaveLength(1);
    expect(created[0]!.assigneeIds).toEqual([ben.id]);
    expect(created[0]!.dueDate).toBeTruthy();
    expect((await as(ana).get(`/api/tasks/${created[0]!.id}/checklist`)).data.items).toHaveLength(2);
    const c = (await as(ben).post(`/api/automations/${r.id}/run`, { opId: op() })).data;
    expect(c).toMatchObject({ state: 'skipped' });
    expect(c.reason).toContain('schon angelegt');
    expect((await tasks()).filter((t) => t.title === 'Material und Raum prüfen')).toHaveLength(1);
  });

  it('A04 Bereit zur Arbeit: letzter Vorgänger erledigt → Status „Bereit“ (kein zweiter Hinweis)', async () => {
    await rule('A04', 'Bereit', { statusId: ready });
    const vor = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand bestellen' })).data;
    const nach = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand aufbauen', assigneeIds: [ben.id] })).data;
    await as(ana).patch(`/api/tasks/${nach.id}/dependencies`, { opId: op(), add: [vor.id], remove: [] });
    await as(ana).patch(`/api/tasks/${vor.id}`, { opId: op(), expectedVersion: vor.version, patch: { completed: true } });
    await drain();
    expect((await task('Stand aufbauen')).statusId).toBe(ready);
    const hints = (await as(ben).get('/api/notifications')).data.items.filter((n: { kind: string; taskId: string }) => n.taskId === nach.id);
    expect(hints.filter((n: { kind: string }) => n.kind === 'unblocked')).toHaveLength(1);
    expect(hints.some((n: { kind: string }) => n.kind === 'automation')).toBe(false);
  });

  it('A05 Entwurf prüfen: jede neue Fassung bekommt genau ihre Prüfaufgabe, mit der Datei verknüpft', async () => {
    await rule('A05', 'Entwürfe prüfen', { assignTo: { kind: 'person', userId: cleo.id }, dueInWorkdays: 2 });
    const up = await upload(ana, `/api/projects/${pid}/files`, 'Standgrafik.pdf', 'v1');
    const fileId = up.data.file.id;
    await drain();
    await upload(ana, `/api/files/${fileId}/versions`, 'Standgrafik.pdf', 'v2');
    await drain();
    const titles = (await tasks()).map((t) => t.title).filter((x) => x.includes('Standgrafik'));
    expect(titles.sort()).toEqual(['Fassung 1 von „Standgrafik.pdf“ prüfen', 'Fassung 2 von „Standgrafik.pdf“ prüfen']);
    const t2 = await task('Fassung 2 von „Standgrafik.pdf“ prüfen');
    expect(t2.assigneeIds).toEqual([cleo.id]);
    expect((await as(ana).get(`/api/files/${fileId}`)).data.tasks?.length ?? (await links('task', t2.id)).length).toBeGreaterThan(0);
  });

  it('A06 Änderungen angefragt: Nacharbeit für die Anfragende, rückverknüpft – nichts wird entschieden', async () => {
    await rule('A06', 'Nacharbeit', { assignTo: 'requester' });
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Pressetext' })).data;
    const ask = await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, approverId: ben.id });
    await as(ben).post(`/api/approvals/${ask.data.id}/decide`, { opId: op(), decision: 'changes', comment: 'Bitte kürzer.' });
    await drain();
    const n = await task('Nacharbeit: Pressetext');
    expect(n.assigneeIds).toEqual([ana.id]);
    expect(await links('task', n.id)).toEqual([expect.objectContaining({ kind: 'task', id: t.id, relation: 'origin' })]);
    const a = (await as(ana).get(`/api/projects/${pid}/approvals?kind=task&id=${t.id}`)).data.items[0];
    expect(a.state).toBe('changes');
  });

  it('A07 Übergabe: fehlende Angaben werden erklärt; danach Notiz und Folgeschritt mit Herkunft', async () => {
    const r = await rule('A07', 'Übergabe', { label: 'Übergabe vorbereiten', require: ['assignee', 'description'], followUpAssignTo: { kind: 'person', userId: cleo.id } });
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ausstellerliste', assigneeIds: [ben.id] })).data;
    const missing = (await as(ben).post(`/api/automations/${r.id}/run`, { opId: op(), taskId: t.id })).data;
    expect(missing.state).toBe('skipped');
    expect(missing.reason).toBe('Für die Übergabe fehlt noch: Beschreibung.');
    expect((await tasks()).some((x) => x.title === 'Übernahme: Ausstellerliste')).toBe(false);
    const cur = await task('Ausstellerliste');
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: cur.version, patch: { description: '40 von 55 bestätigt.' } });
    const ok = (await as(ben).post(`/api/automations/${r.id}/run`, { opId: op(), taskId: t.id })).data;
    expect(ok.state).toBe('done');
    const f = await task('Übernahme: Ausstellerliste');
    expect(f.assigneeIds).toEqual([cleo.id]);
    const l = await links('task', t.id);
    expect(l.map((x) => `${x.kind}:${x.relation}`).sort()).toEqual(['page:derived', 'task:derived']);
    // Gäste können den Knopf nicht drücken
    expect((await as(gast).post(`/api/automations/${r.id}/run`, { opId: op(), taskId: t.id })).status).toBe(403);
  });

  it('A10 Nachbereitung und A08 Erinnerung vor Stichtag (je Person einmal)', async () => {
    const { addWorkdays: anyDays, holidayCheck, todayIn } = await import('@werft/domain');
    const addWorkdays = (d: string, n: number) => anyDays(d, n, holidayCheck('DE-BW'));
    const today = todayIn(process.env.TZ ?? 'Europe/Berlin');
    await rule('A10', 'Auswertung', { dueInWorkdays: 3 });
    await rule('A08', 'Vor Meilenstein', { anchor: 'milestones', workdays: 3 });
    const ms = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messe', dueDate: addWorkdays(today, 2) })).data;
    await as(ana).patch(`/api/tasks/${ms.id}`, { opId: op(), expectedVersion: ms.version, patch: { milestone: true } });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Flyer drucken', dueDate: addWorkdays(today, 1), assigneeIds: [ben.id] });
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standbau', dueDate: addWorkdays(today, 2), assigneeIds: [ben.id] });
    const { sweepTimeRules } = await import('../src/modules/automations/engine.js');
    await sweepTimeRules(today);
    await sweepTimeRules(today);
    const hints = (await as(ben).get('/api/notifications')).data.items.filter((n: { kind: string }) => n.kind === 'automation');
    expect(hints).toHaveLength(1);
    expect(hints[0].title).toMatch(/\d offene Vorbereitungen bis „Messe“/);
    expect(hints[0].excerpt).toContain('Flyer drucken');
    expect(hints[0].excerpt).toContain('Standbau');
    // Meilenstein erledigt → Auswertungspaket mit neuer Frist
    const cur = await task('Messe');
    await as(ana).patch(`/api/tasks/${ms.id}`, { opId: op(), expectedVersion: cur.version, patch: { completed: true } });
    await drain();
    const a = await task('Auswertung: Messe');
    expect(a.dueDate).toBe(addWorkdays(today, 3));
    expect(a.assigneeIds).toEqual([ana.id]);
    expect((await as(ana).get(`/api/tasks/${a.id}/checklist`)).data.items).toHaveLength(3);
  });

  it('Rechteentzug: Regel einer ehemaligen Leitung läuft nicht, sondern meldet „nicht mehr berechtigt“', async () => {
    const r = await rule('A03', 'Paket B', { label: 'Paket B', title: 'Paket B', checklist: [], once: false });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    const c = snap.members.find((m: { userId: string }) => m.userId === cleo.id);
    await as(ana).patch(`/api/projects/${pid}/members/${cleo.id}`, { opId: op(), expectedVersion: c.version, patch: { role: 'lead' } });
    const me = (await as(cleo).get(`/api/projects/${pid}/snapshot`)).data.members.find((m: { userId: string }) => m.userId === ana.id);
    await as(cleo).patch(`/api/projects/${pid}/members/${ana.id}`, { opId: op(), expectedVersion: me.version, patch: { role: 'member' } });
    const run = (await as(ben).post(`/api/automations/${r.id}/run`, { opId: op() })).data;
    expect(run.state).toBe('failed');
    expect(run.reason).toContain('Nicht mehr berechtigt');
    const rules = (await as(cleo).get(`/api/projects/${pid}/automations`)).data.items;
    expect(rules.find((x: { id: string }) => x.id === r.id)).toMatchObject({ state: 'error' });
    expect((await tasks()).some((t) => t.title === 'Paket B')).toBe(false);
    // Kettenlimit
    const { execute } = await import('../src/modules/automations/engine.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [row] = await db.select().from(schema.automationRule).where(eq(schema.automationRule.id, r.id));
    const res = await execute(row!, { workspaceId: ws, projectId: pid, trigger: 'manual.project', target: { kind: 'project', id: pid }, key: 'kette', actorId: null, day: '2026-11-02' }, 3, []);
    expect(res.reason).toContain('Kettenlimit');
  });

  it('Duplizieren: Regeln kommen pausiert mit', async () => {
    const copy = (await as(cleo).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Messe 2027' })).data;
    const rules = (await as(cleo).get(`/api/projects/${copy.id}/automations`)).data.items as { state: string; ownerId: string }[];
    expect(rules.length).toBeGreaterThan(5);
    expect(new Set(rules.map((x) => x.state))).toEqual(new Set(['paused']));
    expect(new Set(rules.map((x) => x.ownerId))).toEqual(new Set([cleo.id]));
  });
});
