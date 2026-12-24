import { randomUUID } from 'node:crypto';
import { addDays, todayIn } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; dueDate: string | null; assigneeIds: string[]; listId: string; version: number; completedAt: string | null };

/**
 * Bestandsprüfung W0 (Ergänzungsbericht S. 4/26): durchgängige Tests der vier Pilotvorlagen T13, T08, T31, T19 mit den
 * Abnahmeszenarien aus dem Entwicklerbericht (S. 19–21) – nur mit dem, was Werft heute kann. Je Pilot: Ziel und
 * erster Schritt, Herkunft, Material, Entscheidung, Rückweg und „was darf mein Gegenüber sehen“.
 * Alle Personen sind Testkonten; keine echten Gäste, keine Mails nach außen.
 */
dbDescribe('Pilotvorlagen (Bestandsprüfung W0)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied (Dozentin, Messeleitung, Gestaltung, Finanzen)
  const as = (u: User) => client(app, u.cookie);
  const pub = () => client(app);
  const today = todayIn('Europe/Berlin');
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* alle */
    }
  };
  const upload = (u: User, url: string, name: string, body: string) =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const install = async (key: string, body: object) => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), anchors: {}, roles: {}, modules: [], ...body });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    return r.data.id as string;
  };
  const snap = async (u: User, pid: string) => (await as(u).get(`/api/projects/${pid}/snapshot`)).data;
  const tasks = async (u: User, pid: string) => (await as(u).get(`/api/projects/${pid}/tasks?state=all`)).data.items as Task[];
  const byTitle = (list: Task[], title: string) => {
    const t = list.find((x) => x.title === title);
    if (!t) throw new Error(`Aufgabe fehlt: ${title}`);
    return t;
  };
  const areaId = async (pid: string, name: string) => (await snap(ana, pid)).areas.find((a: { name: string }) => a.name === name).id as string;
  const folderId = async (pid: string, name: string) => (await as(ana).get(`/api/projects/${pid}/files`)).data.folders.find((f: { name: string }) => f.name === name).id as string;
  const guest = async (pid: string, email: string, name: string, scope: object) => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email, ...scope });
    if (inv.status !== 201) throw new Error(JSON.stringify(inv.data));
    const acc = await pub().post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    return { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id } as User;
  };
  const assign = (taskId: string, userId: string) => as(ana).patch(`/api/tasks/${taskId}/assignees`, { opId: op(), add: [userId] });
  const links = async (u: User, pid: string, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as { kind: string; id: string; title: string; relation: string | null }[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('Pilot 1 – T13 Workshop: ohne Datum starten, Helfer getrennt, Material, Anmeldung, Rückmeldung → Nacharbeit', async () => {
    const pid = await install('T13', { name: 'Workshop Robotik', roles: { dozentin: ben.id }, modules: ['anmeldung'] });
    // Ziel und erster Schritt ohne Erklärung
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    expect(plan.firstStep).toMatch(/Briefing/);
    expect((await snap(ana, pid)).project.purpose).toMatch(/Lernziel/);
    // Termin später setzen
    await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan.version, date: addDays(today, 30) });
    let all = await tasks(ana, pid);
    expect(byTitle(all, 'Workshop durchführen').dueDate).toBe(addDays(today, 30));

    // zwei Helfer: Bereich „Helfer“, Ausführen, nur eigene Aufgaben
    const helfer = await areaId(pid, 'Helfer');
    const scope = { access: 'execute', wholeProject: false, areaIds: [helfer], onlyAssigned: true };
    const h1 = await guest(pid, 'helfer1@extern.test', 'Hugo Helfer', scope);
    const h2 = await guest(pid, 'helfer2@extern.test', 'Hanna Helferin', scope);
    await assign(byTitle(all, 'Materialliste prüfen').id, h1.id);
    await assign(byTitle(all, 'Technik testen').id, h2.id);
    const t1 = (await tasks(h1, pid)).map((t) => t.title);
    const t2 = (await tasks(h2, pid)).map((t) => t.title);
    expect(t1).toEqual(['Materialliste prüfen']);
    expect(t2).toEqual(['Technik testen']);
    // Helfer sehen Material im Helferbereich, nicht die interne Auswertung, nicht den Eingang
    const material = await folderId(pid, 'Freigegebenes Material');
    const f = await upload(ana, `/api/projects/${pid}/files?folder=${material}`, 'Ablauf.txt', 'Fassung 1');
    expect(f.status).toBe(201);
    await upload(ana, `/api/files/${f.data.file.id}/versions`, 'Ablauf.txt', 'Fassung 2');
    const seen = (await as(h1).get(`/api/projects/${pid}/files?folder=${material}`)).data.files as { id: string; version: number }[];
    expect(seen.map((x) => x.id)).toEqual([f.data.file.id]);
    const h1Snap = await snap(h1, pid);
    expect(h1Snap.lists.map((l: { name: string }) => l.name)).not.toContain('Nachbereitung');
    expect((await as(h1).get(`/api/projects/${pid}/intake`)).status).toBe(404);
    expect((await as(h1).get(`/api/projects/${pid}/pages`)).data.items.map((p: { title: string }) => p.title)).toEqual([]); // Briefing/Ablauf liegen nicht im Helferbereich

    // Anmeldung: Formular ist Entwurf, erst die Leitung öffnet es; Teilnehmende sehen nur das Formular
    const form = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items[0];
    expect(form.state).toBe('draft');
    expect((await pub().get(`/api/f/${form.token}`)).status).toBe(410);
    await as(ana).patch(`/api/forms/${form.id}`, { opId: op(), expectedVersion: form.version, patch: { state: 'open' } });
    const view = (await pub().get(`/api/f/${form.token}`)).data;
    expect(JSON.stringify(view)).not.toMatch(/Hugo|Hanna|helfer|Briefing|Workshop Robotik planen/);
    const answers = { name: 'Tina Teilnehmerin', email: 'tina@schule.test', datenschutz: true };
    const s1 = await pub().post(`/api/f/${form.token}`, { submissionId: randomUUID(), answers });
    const s2 = await pub().post(`/api/f/${form.token}`, { submissionId: randomUUID(), answers });
    expect(s2.data.receipt).toBe(s1.data.receipt); // doppelte Anmeldung = ein Vorgang
    const intake = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items;
    expect(intake).toHaveLength(1);
    expect((await as(h1).get(`/api/intake/${intake[0].id}`)).status).toBe(404);
    // Teilnehmerangaben bleiben intern: Helfer und Dozentin (Mitglied ohne Auswertungsbereich) sehen sie nicht
    expect((await as(ben).get(`/api/intake/${intake[0].id}`)).status).toBe(404);

    // Rückmeldung an der Materialdatei → Nacharbeit; beide Richtungen nachvollziehbar
    const cid = randomUUID();
    await as(ana).post(`/api/files/${f.data.file.id}/comments`, { opId: op(), id: cid, body: 'Seite 3 ist veraltet' });
    const derived = await as(ana).post(`/api/files/${f.data.file.id}/comments/${cid}/task`, { opId: op(), title: 'Seite 3 aktualisieren' });
    expect(derived.status).toBe(201);
    const taskId = derived.data.task?.id ?? derived.data.id;
    const fb = (await as(ana).get(`/api/tasks/${taskId}/feedback`)).data.items;
    expect(fb).toEqual([expect.objectContaining({ id: cid })]);
    expect((await links(ana, pid, 'task', taskId)).find((l) => l.kind === 'file')).toMatchObject({ id: f.data.file.id, relation: 'origin' });
  });

  it('Pilot 2 – T08 Messe: Messebeginn verschieben, fester Drucktermin bleibt, Agentur/Standteam getrennt, Grafikfassung und Abnahme, Widerruf', async () => {
    const start = addDays(today, 90);
    const pid = await install('T08', { name: 'Messe Didacta', anchors: { messebeginn: start, messeende: addDays(start, 4) }, roles: { messeleitung: ben.id } });
    let all = await tasks(ana, pid);
    expect(byTitle(all, 'Standgrafik zur Abnahme bereitstellen').dueDate).toBe(addDays(start, -30));
    // Druckfreigabe von Hand festlegen → bleibt beim Verschieben
    const druck = byTitle(all, 'Druckfreigabe an der Grafikdatei erteilen');
    const fixed = addDays(start, -25);
    await as(ana).patch(`/api/tasks/${druck.id}`, { opId: op(), expectedVersion: druck.version, patch: { dueDate: fixed } });
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    const later = addDays(start, 7);
    const prev = (await as(ana).get(`/api/projects/${pid}/anchors/messebeginn/preview?date=${later}`)).data;
    expect(prev.fixed.map((x: { title: string }) => x.title)).toContain('Druckfreigabe an der Grafikdatei erteilen');
    await as(ana).put(`/api/projects/${pid}/anchors/messebeginn`, { opId: op(), expectedVersion: plan.version, date: later });
    all = await tasks(ana, pid);
    expect(byTitle(all, 'Transport und Materialpackliste bestätigen').dueDate).toBe(addDays(later, -14));
    expect(byTitle(all, 'Druckfreigabe an der Grafikdatei erteilen').dueDate).toBe(fixed);
    // W5 (Fassung 3): Messe und Aufbau sind echte Termine und wandern mit; der Aufbau gehört dem Standteam
    const evs = (await as(ana).get(`/api/projects/${pid}/events`)).data.items as { title: string; allDay: boolean; startDay: string; endDay: string; areaId: string | null }[];
    expect(prev.events.map((x: { title: string }) => x.title).sort()).toEqual(['Aufbau und Techniktest', 'Messe']);
    expect(evs.find((e) => e.title === 'Aufbau und Techniktest')).toMatchObject({ allDay: true, startDay: addDays(later, -1), areaId: await areaId(pid, 'Standteam') });
    expect(evs.find((e) => e.title === 'Messe')).toMatchObject({ allDay: true, startDay: later });
    // Messeende nachziehen → mehrtägiger Termin
    const plan2 = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    await as(ana).put(`/api/projects/${pid}/anchors/messeende`, { opId: op(), expectedVersion: plan2.version, date: addDays(later, 3) });
    const messe = ((await as(ana).get(`/api/projects/${pid}/events`)).data.items as typeof evs).find((e) => e.title === 'Messe')!;
    expect(messe).toMatchObject({ startDay: later, endDay: addDays(later, 3) });

    // Agentur nur in „Abstimmung Agentur“, Standteam nur eigene Einsätze; Budget nur intern
    const agentur = await guest(pid, 'agentur@extern.test', 'Agentur Blau', { access: 'edit', wholeProject: false, areaIds: [await areaId(pid, 'Abstimmung Agentur')] });
    const stand = await guest(pid, 'stand@extern.test', 'Stefan Stand', { access: 'execute', wholeProject: false, areaIds: [await areaId(pid, 'Standteam')], onlyAssigned: true });
    await assign(byTitle(all, 'Aufbau samt Techniktest abschließen').id, stand.id);
    const aTitles = (await tasks(agentur, pid)).map((t) => t.title);
    expect(aTitles).toEqual(expect.arrayContaining(['Standgrafik zur Abnahme bereitstellen', 'Druckfreigabe an der Grafikdatei erteilen']));
    expect(aTitles).not.toContain('Aufbau samt Techniktest abschließen');
    expect((await tasks(stand, pid)).map((t) => t.title)).toEqual(['Aufbau samt Techniktest abschließen']);
    for (const g of [agentur, stand]) expect((await snap(g, pid)).lists.map((l: { name: string }) => l.name)).not.toContain('Budget');
    expect((await snap(ben, pid)).lists.map((l: { name: string }) => l.name)).not.toContain('Budget'); // Team-Bereich: nur Leitung/Bereichsteam

    // Grafik Fassung 1 → Änderungswunsch → Fassung 2 → namentliche Abnahme genau dieser Fassung
    const grafik = await folderId(pid, 'Standgrafik');
    const f = await upload(agentur, `/api/projects/${pid}/files?folder=${grafik}`, 'Rueckwand.txt', 'Fassung 1');
    expect(f.status).toBe(201);
    const a1 = await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: f.data.file.id, approverId: ben.id });
    await as(ben).post(`/api/approvals/${a1.data.id}/decide`, { opId: op(), decision: 'changes', comment: 'Logo größer' });
    await upload(agentur, `/api/files/${f.data.file.id}/versions`, 'Rueckwand.txt', 'Fassung 2');
    const a2 = await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: f.data.file.id, approverId: ben.id });
    expect(a2.data.versionNumber).toBe(2);
    await as(ben).post(`/api/approvals/${a2.data.id}/decide`, { opId: op(), decision: 'approved' });
    const history = (await as(ana).get(`/api/projects/${pid}/approvals?kind=file&id=${f.data.file.id}`)).data.items as { state: string; versionNumber: number }[];
    expect(history.map((h) => `${h.versionNumber}:${h.state}`)).toEqual(['2:approved', '1:changes']);
    // Agentur kann nicht abnehmen lassen (keine Anfragen durch Gäste) – Abnahme bleibt eigener Schritt
    expect((await as(agentur).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: f.data.file.id, approverId: ana.id })).status).toBe(403);

    // Gastzugang der Agentur beenden → sofort kein Zugriff mehr
    const members = (await snap(ana, pid)).members as { userId: string; role: string }[];
    expect(members.some((m) => m.userId === agentur.id && m.role === 'guest')).toBe(true);
    expect((await as(ana).del(`/api/projects/${pid}/members/${agentur.id}`, { opId: op() })).status).toBeLessThan(300);
    expect((await as(agentur).get(`/api/projects/${pid}/snapshot`)).status).toBe(404);
    expect((await as(agentur).get(`/api/files/${f.data.file.id}`)).status).toBe(404);
  });

  it('Pilot 3 – T31 Kundenentwurf: zwei Rückmeldungen derselben Aufgabe, Nacharbeit per Regel, Abnahme genau einer Fassung, Kalkulation intern', async () => {
    const pid = await install('T31', { name: 'Plakat Sommerakademie', roles: { gestaltung: ben.id } });
    expect((await as(ana).get(`/api/projects/${pid}`)).data.tools).toContain('approvals'); // W5: Fassung 3 mit Freigaben-Register
    const kunde = await guest(pid, 'kunde@extern.test', 'Kira Kundin', { access: 'comment', wholeProject: false, areaIds: [await areaId(pid, 'Entwurf')] });
    expect((await tasks(kunde, pid)).map((t) => t.title)).not.toContain('Aufwand nachhalten');
    expect((await snap(kunde, pid)).lists.map((l: { name: string }) => l.name)).not.toContain('Kalkulation');

    // Regeln kommen pausiert mit; Nacharbeit (A06) bewusst einschalten
    const rules = (await as(ana).get(`/api/projects/${pid}/automations`)).data.items as { id: string; recipe: string; state: string; version: number }[];
    expect(rules.map((r) => `${r.recipe}:${r.state}`).sort()).toEqual(['A05:paused', 'A06:paused']);
    const a06 = rules.find((r) => r.recipe === 'A06')!;
    expect((await as(ana).patch(`/api/automations/${a06.id}`, { opId: op(), expectedVersion: a06.version, patch: { state: 'active' } })).status).toBe(200);

    // Fassung 1, zwei Rückmeldungen der Kundin → beide derselben vorhandenen Aufgabe zuordnen
    const folder = await folderId(pid, 'Entwürfe');
    const f = await upload(ben, `/api/projects/${pid}/files?folder=${folder}`, 'Plakat.txt', 'Fassung 1');
    const ids: string[] = [randomUUID(), randomUUID()];
    for (const [i, id] of ids.entries()) expect((await as(kunde).post(`/api/files/${f.data.file.id}/comments`, { opId: op(), id, body: `Rückmeldung ${i + 1}` })).status).toBe(201);
    const einarbeiten = byTitle(await tasks(ana, pid), 'Rückmeldungen zu Fassung 1 einarbeiten');
    const comments = (await as(ben).get(`/api/files/${f.data.file.id}/comments`)).data.items as { id: string; version: number; state: string }[];
    for (const id of ids) {
      const c = comments.find((x) => x.id === id)!;
      expect((await as(ben).put(`/api/files/${f.data.file.id}/comments/${id}/task`, { opId: op(), expectedVersion: c.version, taskId: einarbeiten.id })).status).toBe(200);
    }
    expect((await as(ben).get(`/api/tasks/${einarbeiten.id}/feedback`)).data.items).toHaveLength(2);
    expect((await tasks(ana, pid)).filter((t) => /Rückmeldung/.test(t.title))).toHaveLength(1); // keine Zusatzaufgaben
    // Erledigen klärt die Rückmeldungen nicht automatisch
    const cur = (await as(ben).get(`/api/tasks/${einarbeiten.id}`)).data;
    await as(ben).patch(`/api/tasks/${einarbeiten.id}`, { opId: op(), expectedVersion: cur.version, patch: { completed: true } });
    const after = (await as(ben).get(`/api/files/${f.data.file.id}/comments`)).data.items as { id: string; state: string }[];
    expect(after.filter((c) => ids.includes(c.id)).map((c) => c.state)).toEqual(['open', 'open']);

    // Fassung 2 → Abnahme durch die namentliche Kundin: Änderungswunsch → Regel bereitet Nacharbeit vor
    await upload(ben, `/api/files/${f.data.file.id}/versions`, 'Plakat.txt', 'Fassung 2');
    const r2 = await as(ben).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: f.data.file.id, approverId: kunde.id });
    expect(r2.status).toBe(201);
    await as(kunde).post(`/api/approvals/${r2.data.id}/decide`, { opId: op(), decision: 'changes', comment: 'Datum fehlt' });
    await drain();
    const nach = (await tasks(ana, pid)).filter((t) => !t.completedAt && /Nacharbeit|Änderung/i.test(t.title));
    expect(nach).toHaveLength(1);
    expect(nach[0]!.assigneeIds).toEqual([ben.id]); // wer angefragt hat
    // Fassung 3 → angenommen; Abnahme gilt nur für Fassung 3, die frühere bleibt „Änderungen“
    await upload(ben, `/api/files/${f.data.file.id}/versions`, 'Plakat.txt', 'Fassung 3');
    const r3 = await as(ben).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: f.data.file.id, approverId: kunde.id });
    await as(kunde).post(`/api/approvals/${r3.data.id}/decide`, { opId: op(), decision: 'approved' });
    const h = (await as(kunde).get(`/api/projects/${pid}/approvals?kind=file&id=${f.data.file.id}`)).data.items as { state: string; versionNumber: number }[];
    expect(h.map((x) => `${x.versionNumber}:${x.state}`)).toEqual(['3:approved', '2:changes']);
    // neue Fassung trägt die Abnahme nicht still weiter
    await upload(ben, `/api/files/${f.data.file.id}/versions`, 'Plakat.txt', 'Fassung 4');
    expect((await as(ana).get(`/api/projects/${pid}/approvals?kind=file&id=${f.data.file.id}`)).data.items[0]).toMatchObject({ versionNumber: 3, state: 'approved', changedSince: true });
  });

  it('W5: ältere Fassungen rüsten Termine und Freigaben nur auf Wunsch nach – der Termin folgt dem gesetzten Stichtag', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const workshop = addDays(today, 30);
    const old = async (key: string, body: object, tools: string[]) => {
      const pid = await install(key, body);
      const [row] = await db.select().from(schema.project).where(eq(schema.project.id, pid));
      // Legacy projects predate project-owned workpath/module snapshots.
      await db.update(schema.project).set({ settings: { ...row!.settings, planSteps: undefined, planModules: undefined, tools, blueprint: { ...row!.settings!.blueprint!, contentVersion: 2 } } }).where(eq(schema.project.id, pid));
      await db.delete(schema.projectEvent).where(eq(schema.projectEvent.projectId, pid));
      return pid;
    };
    const t13 = await old('T13', { name: 'Alter Workshop', anchors: { workshop } }, ['docs', 'files']);
    const plan = (await as(ana).get(`/api/projects/${t13}/plan`)).data;
    expect(plan.blueprint).toMatchObject({ contentVersion: 2, latestVersion: 7, changes: expect.stringContaining('Fassung 5') });
    expect(plan.workpath).toEqual([]); // ADR 0171: Arbeitsweg nur zur installierten Fassung
    expect(plan.modules.find((m: { key: string }) => m.key === 'termin-nachruesten')).toMatchObject({ installed: false, tools: ['events'], events: 1 });
    expect((await as(ana).get(`/api/projects/${t13}/events`)).data.items).toEqual([]);
    expect((await as(ana).post(`/api/projects/${t13}/modules/termin-nachruesten`, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${t13}`)).data.tools).toContain('events');
    expect((await as(ana).get(`/api/projects/${t13}/events`)).data.items).toEqual([expect.objectContaining({ title: 'Workshop', startDay: workshop, startTime: '09:00', endTime: '16:00' })]);
    // danach wandert er mit dem Stichtag
    const p2 = (await as(ana).get(`/api/projects/${t13}/plan`)).data;
    await as(ana).put(`/api/projects/${t13}/anchors/workshop`, { opId: op(), expectedVersion: p2.version, date: addDays(workshop, 2) });
    expect((await as(ana).get(`/api/projects/${t13}/events`)).data.items[0].startDay).toBe(addDays(workshop, 2));

    const t31 = await old('T31', { name: 'Alter Entwurf' }, ['docs', 'files']);
    expect((await as(ana).post(`/api/projects/${t31}/modules/freigaben-zuschalten`, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${t31}`)).data.tools).toContain('approvals');
    // neue Fassung: kein Nachrüsten
    const neu = await install('T08', { name: 'Neue Messe' });
    expect((await as(ana).get(`/api/projects/${neu}/plan`)).data.modules.map((m: { key: string }) => m.key)).not.toContain('termine-nachruesten');
    expect((await as(ana).post(`/api/projects/${neu}/modules/termine-nachruesten`, { opId: op() })).status).toBe(422);
  });

  it('Pilot 4 – T19 Förderprojekt: vertraulich ohne Links, Anforderung mit Quelle, Abhängigkeiten, Partner ohne Finanzen', async () => {
    const abgabe = addDays(today, 60);
    const plan = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T19/plan`, { anchors: { abgabe }, roles: {}, modules: [] })).data;
    expect(plan.notCreated.join(' ')).toMatch(/Teilen per Link ist zu Beginn aus/);
    const pid = await install('T19', { name: 'Förderung MINT-Tage', anchors: { abgabe, bericht: addDays(abgabe, 365) }, roles: { finanzen: ben.id } });
    // R4: Teilen per Link ist aus – weder Projektlink noch Freigabelink
    expect((await snap(ana, pid)).project.sharing).toBe('off');
    const link = await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'view' });
    expect(link.status).toBe(422);
    expect(link.data.message).toMatch(/Teilen per Link ist in diesem Projekt ausgeschaltet/);

    const all = await tasks(ana, pid);
    expect(byTitle(all, 'Anforderungen aus der Richtlinie übertragen').dueDate).toBe(addDays(abgabe, -30));
    expect((await as(ana).get(`/api/tasks/${byTitle(all, 'Anforderungen aus der Richtlinie übertragen').id}`)).data.description).toMatch(/Quellenangabe/);
    expect(byTitle(all, 'Verwendungsnachweis erstellen').dueDate).toBe(addDays(abgabe, 365));
    // Einreichen wartet auf die interne Prüfung
    expect((await as(ana).get(`/api/tasks/${byTitle(all, 'Antrag einreichen').id}`)).data.blockers).toBe(1);
    // Anforderung als eigene Aufgabe mit Quellenlink (Herkunft aus der Notiz „Nachweispflichten“)
    const pages = (await as(ana).get(`/api/projects/${pid}/pages`)).data.items as { id: string; title: string }[];
    expect(pages.map((p) => p.title)).toEqual(expect.arrayContaining(['Förderziel']));

    // Partner nur in „Partner“: Durchführung ja, Abrechnung/Nachweise/Finanzen nein
    const partner = await guest(pid, 'partner@extern.test', 'Paula Partner', { access: 'comment', wholeProject: false, areaIds: [await areaId(pid, 'Partner')] });
    const lists = (await snap(partner, pid)).lists.map((l: { name: string }) => l.name);
    expect(lists).toContain('Durchführung');
    expect(lists).not.toContain('Abrechnung');
    const ptasks = (await tasks(partner, pid)).map((t) => t.title);
    expect(ptasks).not.toContain('Kostenplan aufstellen');
    expect(ptasks).not.toContain('Belege laufend ablegen');
    const folders = (await as(partner).get(`/api/projects/${pid}/files`)).data.folders.map((f: { name: string }) => f.name);
    expect(folders).not.toContain('Nachweise');
    // Suche verrät keine Finanzinhalte
    expect(JSON.stringify((await as(ana).get(`/api/search?q=Kostenplan&project=${pid}`)).data)).toContain('Kostenplan aufstellen');
    const hits = await as(partner).get(`/api/search?q=Kostenplan&project=${pid}`);
    expect(hits.status).toBe(200);
    expect(JSON.stringify(hits.data)).not.toContain('Kostenplan aufstellen');
  });
});
