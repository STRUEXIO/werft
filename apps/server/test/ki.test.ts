import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { parseExtracted, parseExtractedFull, parseSuggestions } from '../src/modules/ai/service.js';
import { parseTriage } from '../src/modules/ai/intake.js';
import { cleanForm } from '../src/modules/ai/forms.js';
import { cleanWritten } from '../src/modules/ai/write.js';
import { parseMinutes } from '../src/modules/ai/minutes.js';
import { randomUUID } from 'node:crypto';

type User = { cookie: string; id: string };

/**
 * F15 (ADR 0294): KI optional mit eigener Schnittstelle – nur nach erfolgreichem Test gespeichert, Schlüssel nie
 * zurück; Zusammenfassung und Aufgabenvorschläge senden nur Sichtbares (Titel, Status, Termine, Namen), keine
 * Beschreibungen; Richtlinie „KI-Funktionen“ schaltet ab; Gäste nie; jede Anfrage im Audit-Log ohne Inhalt.
 */
dbDescribe('KI (F15)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let server: Server;
  let base = '';
  const got: { path: string; auth: string; body: { model: string; messages: { role: string; content: string }[] } }[] = [];
  let answer = 'Alles im Plan.';
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand buchen', listId: list, dueDate: '2020-01-10', assigneeIds: [ben.id] })).data;
    expect((await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { description: 'GEHEIME BESCHREIBUNG' } })).status).toBe(200);
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.headers.authorization !== 'Bearer sk-richtig') {
          res.statusCode = 401;
          return res.end('{}');
        }
        got.push({ path: req.url!, auth: String(req.headers.authorization), body: JSON.parse(body) });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: got.length === 1 ? 'OK' : answer } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  });
  afterAll(() => server?.close());

  it('Vorschläge aus JSON oder Listen lesen', () => {
    expect(parseSuggestions('Hier: [{"title":"Stand buchen","note":"früh"},{"title":"Flyer drucken"}]')).toEqual([{ title: 'Stand buchen', note: 'früh' }, { title: 'Flyer drucken', note: null }]);
    expect(parseSuggestions('Aufgaben:\n1. **Stand buchen** – früh dran sein\n- Flyer drucken')).toEqual([{ title: 'Stand buchen', note: 'früh dran sein' }, { title: 'Flyer drucken', note: null }]);
  });

  it('ohne Schnittstelle aus; Einrichtung nur Instanz-Admin, nur nach Test, Schlüssel nie zurück', async () => {
    expect((await as(ana).get(`/api/projects/${pid}/ai`)).data).toEqual({ enabled: false, host: null, model: null, journal: false });
    expect((await as(ana).post(`/api/projects/${pid}/ai/summary`, {})).status).toBe(404);
    expect((await as(ana).get('/api/admin/integrations/ai')).status).toBe(403);
    const bad = await client(app, admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base, model: 'llama3', apiKey: 'sk-falsch' });
    expect(bad.status).toBe(502);
    expect((await client(app, admin).get('/api/admin/integrations/ai')).data.configured).toBe(false);
    const ok = await client(app, admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base + '/', model: 'llama3', apiKey: 'sk-richtig' });
    expect(ok.data).toMatchObject({ configured: true, kind: 'openai', baseUrl: base, model: 'llama3', hasKey: true });
    expect(JSON.stringify(ok.data)).not.toContain('sk-richtig');
    expect(got[0]!.path).toBe('/v1/chat/completions');
  });

  it('Zusammenfassung: nur Titel, Status, Termine, Namen – keine Beschreibung; im Audit-Log ohne Inhalt', async () => {
    expect((await as(ben).get(`/api/projects/${pid}/ai`)).data).toMatchObject({ enabled: true, model: 'llama3', host: expect.stringContaining('127.0.0.1') });
    const r = await as(ben).post(`/api/projects/${pid}/ai/summary`, {});
    expect(r.data).toMatchObject({ text: 'Alles im Plan.', model: 'llama3' });
    const sent = got.at(-1)!.body.messages.map((m) => m.content).join('\n');
    expect(sent).toContain('Stand buchen');
    expect(sent).toContain('überfällig');
    expect(sent).toContain('ben');
    expect(sent).not.toContain('GEHEIME BESCHREIBUNG');
    const log = (await client(app, admin).get('/api/admin/audit?action=ai.summary')).data;
    const entry = (log.items ?? []).find((x: { action: string }) => x.action === 'ai.summary');
    expect(entry).toBeTruthy();
    expect(JSON.stringify(entry)).not.toContain('Stand buchen');
  });

  it('Statusbericht entwerfen: Vorschlag für Projektstatus und Bericht, nie automatisch übernommen', async () => {
    const { parseReport } = await import('../src/modules/ai/service.js');
    expect(parseReport('Text ohne JSON')).toEqual({ health: null, note: null, text: 'Text ohne JSON' });
    answer = '{"health":"at_risk","note":"Stand buchen ist überfällig.","report":"Stand\\n- läuft"}';
    const before = (await as(ana).get(`/api/projects/${pid}`)).data.health ?? null;
    const r = await as(ben).post(`/api/projects/${pid}/ai/report`, {});
    expect(r.data).toMatchObject({ health: 'at_risk', note: 'Stand buchen ist überfällig.', text: 'Stand\n- läuft', model: 'llama3' });
    const sent = got.at(-1)!.body.messages.map((m) => m.content).join('\n');
    expect(sent).toContain('Aufgaben gesamt');
    expect(sent).not.toContain('GEHEIME BESCHREIBUNG');
    expect((await as(ana).get(`/api/projects/${pid}`)).data.health ?? null).toEqual(before);
  });

  it('Wochenbericht per E-Mail nur an sich selbst; Aufgabe zusammenfassen', async () => {
    const { config } = await import('../src/app/config.js');
    const smtp = config.smtp;
    config.smtp = smtp ?? { host: 'localhost', port: 25, secure: false, user: null, password: null, from: 'werft@test' };
    try {
      expect((await as(ben).put(`/api/projects/${pid}/ai/weekly`, { weekday: 1 })).data).toEqual({ weekday: 1, mail: true });
      answer = '{"health":"on_track","note":"Läuft.","report":"Stand\\n- gut"}';
      const { runWeekly } = await import('../src/modules/ai/more.js');
      const { runOneJob } = await import('../src/platform/jobs.js');
      const { sentMails } = await import('../src/platform/mail.js');
      sentMails.length = 0;
      // Montag 7. Dezember 2026, 9 Uhr in Berlin – Sonntag nicht
      expect(await runWeekly(new Date('2026-12-06T09:00:00Z'))).toBe(0);
      expect(await runWeekly(new Date('2026-12-07T08:00:00Z'))).toBe(1);
      expect(await runWeekly(new Date('2026-12-07T09:00:00Z'))).toBe(0);
      while (await runOneJob()) {
        /* Mails */
      }
      const m = sentMails.find((x) => x.subject.includes('Entwurf Statusbericht'));
      expect(m?.to).toBe('ben@werft.test');
      expect(m?.quote).toBe('Stand\n- gut');
      expect((await as(ben).put(`/api/projects/${pid}/ai/weekly`, { weekday: null })).data.weekday).toBeNull();
    } finally {
      config.smtp = smtp;
    }
    answer = 'Es geht um den Messestand; Ben ist dran.';
    const t = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items.find((x: { title: string }) => x.title === 'Stand buchen');
    await as(ana).post(`/api/tasks/${t.id}/comments`, { opId: op(), id: crypto.randomUUID(), body: 'Angebot liegt vor' });
    const r = await as(ben).post(`/api/tasks/${t.id}/ai/summary`, {});
    expect(r.data.text).toBe('Es geht um den Messestand; Ben ist dran.');
    const sent = got.at(-1)!.body.messages.map((x) => x.content).join('\n');
    expect(sent).toContain('GEHEIME BESCHREIBUNG');
    expect(sent).toContain('Angebot liegt vor');
  });

  it('ADR 0309: Aufgaben aus Text lesen – nur echte Tage, nur Projektmitglieder', () => {
    const m = [{ id: 'u1', name: 'Ben Berg' }];
    expect(parseExtracted('[{"title":"Angebot schicken","note":"an Messe","due":"2027-02-30","person":"ben berg"},{"title":"Raum buchen","due":"2027-03-01","person":"Fremd"}]', m)).toEqual([
      { title: 'Angebot schicken', note: 'an Messe', due: null, assigneeId: 'u1', assigneeName: 'Ben Berg' },
      { title: 'Raum buchen', note: null, due: '2027-03-01', assigneeId: null, assigneeName: null },
    ]);
    expect(parseExtracted('- Flyer drucken', m)).toEqual([{ title: 'Flyer drucken', note: null, due: null, assigneeId: null, assigneeName: null }]);
  });

  it('0.371.3: Antwort im ```json-Block und abgeschnittene Antwort – vollständige Aufgaben bleiben, kein JSON als Titel', () => {
    const m = [{ id: 'u1', name: 'Ben Berg' }];
    const fenced = '```json\n[{"title":"Logs prüfen","note":"Pfad [a]/{b}","due":null,"person":null},{"title":"DEBUG prüfen"}]\n```';
    expect(parseExtractedFull(fenced, m)).toEqual({ tasks: [
      { title: 'Logs prüfen', note: 'Pfad [a]/{b}', due: null, assigneeId: null, assigneeName: null },
      { title: 'DEBUG prüfen', note: null, due: null, assigneeId: null, assigneeName: null },
    ], cut: false });
    const cut = '```json\n[\n  {"title": "Konto prüfen", "note": "Passwort \\"root\\" {alt}", "due": "2026-12-15", "person": "Ben Berg"},\n  {"title": "Logs prüfen", "note": "Aufrufe von /account-verifiz';
    expect(parseExtractedFull(cut, m)).toEqual({ tasks: [
      { title: 'Konto prüfen', note: 'Passwort "root" {alt}', due: '2026-12-15', assigneeId: 'u1', assigneeName: 'Ben Berg' },
    ], cut: true });
    // nur Bruchstücke: keine Zeile mit JSON-Syntax wird zur Aufgabe
    expect(parseSuggestions('```json\n[\n{"title": "Kaputt').map((x) => x.title)).toEqual([]);
  });

  it('ADR 0309: Aufgaben aus Text – Vorschau, Mitgliederliste ohne Gäste, Audit ohne Inhalt', async () => {
    const gast = await inviteNewUser(app, admin, ws, 'gast@werft.test');
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: gast.id, role: 'member' });
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'edit', guestWhole: true }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, gast.id)));
    const names = new Map((await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user)).map((u) => [u.id, u.name]));
    const benName = names.get(ben.id)!;
    answer = `[{"title":"Standplan an Messe schicken","due":"2027-01-15","person":${JSON.stringify(benName)}}]`;
    const before = got.length;
    expect([403, 404]).toContain((await as(gast).post(`/api/projects/${pid}/ai/extract`, { text: 'Bitte schick den Standplan bis 15.1.' })).status);
    const r = await as(ana).post(`/api/projects/${pid}/ai/extract`, { text: 'Hallo Ana, bitte schick den Standplan bis 15.1. an die Messe. VERTRAULICH-123' });
    expect(r.status).toBe(200);
    expect(r.data.tasks).toHaveLength(1);
    expect(r.data.tasks[0]).toEqual({ title: 'Standplan an Messe schicken', note: null, due: '2027-01-15', assigneeId: ben.id, assigneeName: benName, existing: null });
    const sent = got[got.length - 1]!.body.messages;
    expect(got.length).toBe(before + 1);
    expect(sent[1]!.content).toContain('VERTRAULICH-123');
    expect(sent[0]!.content).toContain(benName);
    expect(sent[0]!.content).not.toContain(names.get(gast.id)!);
    const log = JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.extract`)).data);
    expect(log).toContain('ai.extract');
    expect(log).not.toContain('VERTRAULICH');
    // nothing was created
    expect(JSON.stringify((await as(ana).get(`/api/projects/${pid}/snapshot`)).data)).not.toContain('Standplan');
  });

  it('ADR 0310: Einordnungsvorschlag lesen', () => {
    expect(parseTriage('Klar: {"summary":"Workshop-Anfrage","area":"Schulen","person":"Ben","state":"maybe","needsReply":true,"reason":"Termin fehlt"}')).toEqual({ summary: 'Workshop-Anfrage', reason: 'Termin fehlt', area: 'Schulen', person: 'Ben', state: null, needsReply: true });
    expect(parseTriage('nur Text')).toMatchObject({ summary: 'nur Text', area: null, person: null, state: null, needsReply: null });
  });

  it('ADR 0310: Eingang einordnen – nur ausführbare Vorschläge, keine internen Notizen, nichts geändert, Audit ohne Inhalt', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const p = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.project;
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: [...new Set([...p.tools, 'intake'])] } })).status).toBe(200);
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Schulen' })).data;
    const id = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Anfrage Robotik', body: 'Hallo, wir möchten einen Workshop. ANFRAGETEXT', senderName: 'Schule Nord', senderEmail: 'info@schule-nord.test' })).status).toBe(201);
    expect((await as(ana).post(`/api/intake/${id}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'INTERNE NOTIZ' })).status).toBe(201);
    const [b] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, ben.id));
    answer = JSON.stringify({ summary: 'Schule fragt Workshop an.', area: 'schulen', person: b!.name, state: 'clarify', needsReply: true, reason: 'Termin fehlt.' });
    const before = got.length;
    const r = await as(ana).post(`/api/intake/${id}/ai/triage`, {});
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ summary: 'Schule fragt Workshop an.', reason: 'Termin fehlt.', area: { id: area.id, name: 'Schulen' }, assignee: { id: ben.id, name: b!.name }, state: 'clarify', needsReply: true });
    expect(got.length).toBe(before + 1);
    const sent = JSON.stringify(got[got.length - 1]!.body.messages);
    expect(sent).toContain('ANFRAGETEXT');
    expect(sent).toContain('Schulen');
    expect(sent).not.toContain('INTERNE NOTIZ');
    expect(sent).not.toContain('info@schule-nord.test');
    const item = (await as(ana).get(`/api/intake/${id}`)).data.item;
    expect(item).toMatchObject({ state: 'new', assigneeId: null, areaId: null });
    // unknown names are dropped
    answer = JSON.stringify({ summary: 'x', area: 'Gibt es nicht', person: 'Niemand', state: 'spam', needsReply: false });
    expect((await as(ana).post(`/api/intake/${id}/ai/triage`, {})).data).toMatchObject({ area: null, assignee: null, state: 'spam', needsReply: null });
    const log = JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.triage`)).data);
    expect(log).toContain('ai.triage');
    expect(log).not.toContain('ANFRAGETEXT');
  });

  it('ADR 0315: Aufgaben aus einem Vorgang – nur Eingänge gesendet, im Bereich des Vorgangs, verknüpft, Zuständige geprüft', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    const area = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.areas.find((a: { name: string }) => a.name === 'Schulen');
    const id = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Workshop im Mai', body: 'Bitte Angebot bis 20.1. schicken und Raum klären. KUNDENTEXT', senderName: 'Schule Süd', senderEmail: 'post@schule-sued.test', areaId: area.id })).status).toBe(201);
    expect((await as(ana).post(`/api/intake/${id}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'INTERNER VERMERK' })).status).toBe(201);
    const [b] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, ben.id));
    answer = JSON.stringify([{ title: 'Angebot schicken', due: '2027-01-20', person: b!.name }, { title: 'Raum klären', note: 'für den Workshop' }]);
    const before = got.length;
    const r = await as(ana).post(`/api/intake/${id}/ai/extract`, {});
    expect(r.status).toBe(200);
    expect(r.data.tasks).toHaveLength(2);
    expect(got.length).toBe(before + 1);
    const sent = JSON.stringify(got[got.length - 1]!.body.messages);
    expect(sent).toContain('Workshop im Mai');
    expect(sent).toContain('KUNDENTEXT');
    expect(sent).not.toContain('INTERNER VERMERK');
    expect(sent).not.toContain('post@schule-sued.test');
    expect(JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.extract`)).data)).toContain('intake');
    // nothing created yet
    expect(JSON.stringify((await as(ana).get(`/api/projects/${pid}/snapshot`)).data)).not.toContain('Angebot schicken');

    const opId = op();
    expect((await as(ana).post(`/api/intake/${id}/tasks/batch`, { opId: op(), tasks: [{ title: 'x' }] })).data.code).toBe('no_safe_list');
    const body = { opId, safeList: true, tasks: [{ title: 'Angebot schicken', dueDate: '2027-01-20', assigneeIds: [ben.id] }, { title: 'Raum klären', description: 'für den Workshop', assigneeIds: [randomUUID()] }] };
    const c = await as(ana).post(`/api/intake/${id}/tasks/batch`, body);
    expect(c.status).toBe(201);
    expect(c.data.unassigned).toBe(1);
    expect(c.data.items.map((x: { title: string; dueDate: string | null; assigneeIds: string[] }) => [x.title, x.dueDate, x.assigneeIds])).toEqual([
      ['Angebot schicken', '2027-01-20', [ben.id]],
      ['Raum klären', null, []],
    ]);
    for (const t of c.data.items) expect((await db.select({ areaId: schema.task.areaId }).from(schema.task).where(eq(schema.task.id, t.id)))[0]!.areaId).toBe(area.id);
    // same operation again: same answer, nothing doubled
    expect((await as(ana).post(`/api/intake/${id}/tasks/batch`, body)).data.items.map((x: { id: string }) => x.id)).toEqual(c.data.items.map((x: { id: string }) => x.id));
    const d = (await as(ana).get(`/api/intake/${id}`)).data;
    expect(d.item.state).toBe('assigned');
    expect(d.history.filter((h: { kind: string }) => h.kind === 'task')).toHaveLength(2);
    const links = await db.select().from(schema.contentLink).where(and(eq(schema.contentLink.projectId, pid)));
    for (const t of c.data.items) expect(links.some((l) => [l.aId, l.bId].includes(id) && [l.aId, l.bId].includes(t.id))).toBe(true);
    expect((await as(ana).post(`/api/intake/${id}/tasks/batch`, { opId: op(), tasks: [] })).status).toBe(400);
  });

  it('ADR 0311: Formularentwurf säubern – gültig für die normale Prüfung', () => {
    const f = cleanForm(JSON.stringify({ title: 'Anmeldung', intro: 'Hallo', confirm: 'Danke', verifyEmail: true, fields: [
      { key: 'Name!', label: 'Dein Name', kind: 'text', required: true, role: 'name' },
      { label: 'E-Mail', kind: 'email', required: true, role: 'email' },
      { label: 'E-Mail', kind: 'email', required: false, role: 'email' },
      { label: 'Kurs', kind: 'choice', required: true },
      { label: 'Essen', kind: 'choice', required: true, options: ['Vegetarisch', 'Vegan', 'Vegan'] },
      { label: 'Unverträglichkeit', kind: 'long', showIf: { key: 'essen', values: ['Vegan', 'Gibts nicht'] } },
      { label: 'Foto ok?', kind: 'check' },
      { label: 'Fotoart', kind: 'text', showIf: { key: 'foto_ok', values: ['ja'] } },
      { label: 'Hm', kind: 'wunder' },
      { label: 'Datenschutz', kind: 'consent', required: false, role: 'subject' },
    ] }))!;
    expect(f.verifyEmail).toBe(true);
    expect(f.fields.map((x) => [x.key, x.kind, x.required, x.role ?? null])).toEqual([
      ['name', 'text', true, 'name'], ['e_mail', 'email', true, 'email'], ['e_mail_2', 'email', false, null], ['kurs', 'text', true, null], ['essen', 'choice', true, null],
      ['unvertraeglichkeit', 'long', false, null], ['foto_ok', 'check', false, null], ['fotoart', 'text', false, null], ['hm', 'text', false, null], ['datenschutz', 'consent', true, null],
    ]);
    expect(f.fields[4]!.options).toEqual(['Vegetarisch', 'Vegan']);
    expect(f.fields[5]!.showIf).toEqual({ key: 'essen', values: ['Vegan'] });
    expect(f.fields[7]!.showIf).toEqual({ key: 'foto_ok', values: ['true'] });
    expect(cleanForm('Kein JSON')).toBeNull();
    expect(cleanForm('{"fields":[{"label":"A","kind":"section"}]}')).toBeNull();
  });

  it('ADR 0311: Formular aus Beschreibung – nur Leitung, legt nichts an, Ergebnis passt zum Anlegen', async () => {
    answer = JSON.stringify({ title: 'Helfer für das Sommerfest', intro: 'Trag dich ein.', confirm: 'Danke!', fields: [{ label: 'Name', kind: 'text', required: true, role: 'name' }, { label: 'Schicht', kind: 'multi', required: true, options: ['Aufbau', 'Abbau'] }] });
    expect((await as(ben).post(`/api/projects/${pid}/ai/form`, { description: 'Helferanmeldung fürs Sommerfest mit Schichten' })).status).toBe(403);
    const before = got.length;
    const r = await as(ana).post(`/api/projects/${pid}/ai/form`, { description: 'Helferanmeldung fürs Sommerfest mit Schichten' });
    expect(r.status).toBe(200);
    expect(got.length).toBe(before + 1);
    expect(r.data).toMatchObject({ title: 'Helfer für das Sommerfest', verifyEmail: false });
    expect((await as(ana).get(`/api/projects/${pid}/forms`)).data.items).toHaveLength(0);
    const { model: _m, host: _h, ...body } = r.data;
    expect((await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), ...body })).status).toBe(201);
    answer = 'Leider nein.';
    expect((await as(ana).post(`/api/projects/${pid}/ai/form`, { description: 'Irgendein Formular bitte' })).status).toBe(400);
    expect(JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.form`)).data)).not.toContain('Sommerfest');
  });

  it('ADR 0312: Schreibhilfe – Antwort ohne Beiwerk', () => {
    expect(cleanWritten('Hier ist der gekürzte Text:\n\nKurz und gut.')).toBe('Kurz und gut.');
    expect(cleanWritten('„Kurz und gut.“')).toBe('Kurz und gut.');
    expect(cleanWritten('```\nA\n\nB\n```')).toBe('A\n\nB');
    expect(cleanWritten('Er sagte „ja“ und „nein“.')).toBe('Er sagte „ja“ und „nein“.');
  });

  it('ADR 0312: Schreibhilfe – nur der markierte Text, Übersetzungsziel, Audit ohne Inhalt, nie Gäste', async () => {
    answer = 'Here is the translation:\n\nThe stand is booked.';
    const before = got.length;
    const r = await as(ana).post(`/api/projects/${pid}/ai/write`, { text: 'Der Stand ist gebucht. MARKIERT', action: 'translate', target: 'en' });
    expect(r.status).toBe(200);
    expect(r.data.text).toBe('The stand is booked.');
    expect(got.length).toBe(before + 1);
    const m = got[got.length - 1]!.body.messages;
    expect(m[0]!.content).toContain('Englische');
    expect(m[1]!.content).toBe('Der Stand ist gebucht. MARKIERT');
    expect(JSON.stringify(m)).not.toContain('Stand buchen');
    expect((await as(ana).post(`/api/projects/${pid}/ai/write`, { text: 'x', action: 'shorten' })).status).toBe(400);
    expect((await as(ana).post(`/api/projects/${pid}/ai/write`, { text: 'Hallo Welt', action: 'zaubern' })).status).toBe(400);
    const gast = await inviteNewUser(app, admin, ws, 'gast2@werft.test');
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: gast.id, role: 'member' });
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    await db.update(schema.projectMember).set({ role: 'guest', guestAccess: 'edit', guestWhole: true }).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, gast.id)));
    expect([403, 404]).toContain((await as(gast).post(`/api/projects/${pid}/ai/write`, { text: 'Hallo Welt', action: 'fix' })).status);
    expect(JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.write`)).data)).not.toContain('MARKIERT');
  });

  it('ADR 0369: Notiz zusammenfassen – nur der Notiztext, Vorschau, Audit ohne Inhalt; vorhandene Aufgaben erkannt', async () => {
    answer = 'Hier ist die Zusammenfassung:\n\nDer Messestand ist gebucht.\n\nNächste Schritte\n- Flyer drucken';
    const before = got.length;
    const note = 'Besprechung Messe. Der Stand ist gebucht, Flyer fehlen noch. NOTIZINHALT-77';
    const r = await as(ben).post(`/api/projects/${pid}/ai/note-summary`, { text: note });
    expect(r.status).toBe(200);
    expect(r.data.text).toBe('Der Messestand ist gebucht.\n\nNächste Schritte\n- Flyer drucken');
    expect(got.length).toBe(before + 1);
    const m = got[got.length - 1]!.body.messages;
    expect(m[1]!.content).toBe(note);
    expect(JSON.stringify(m)).not.toContain('GEHEIME BESCHREIBUNG');
    expect((await as(ben).post(`/api/projects/${pid}/ai/note-summary`, { text: 'zu kurz' })).status).toBe(400);
    expect(JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.note_summary`)).data)).not.toContain('NOTIZINHALT');
    // Aufgaben aus der Notiz: „Stand buchen“ gibt es schon – nur der Titelvergleich in Werft, die Liste geht nicht an die KI
    answer = '[{"title":"Stände buchen"},{"title":"Flyer drucken"}]';
    const x = await as(ana).post(`/api/projects/${pid}/ai/extract`, { text: note });
    expect(x.status).toBe(200);
    expect(x.data.tasks[0].existing).toMatchObject({ title: 'Stand buchen', done: false });
    expect(x.data.tasks[1].existing).toBeNull();
    expect(JSON.stringify(got[got.length - 1]!.body.messages)).not.toContain('Stand buchen');
  });

  it('ADR 0313: Protokoll lesen – Listen säubern, Aufgaben wie bei „Aufgaben aus Text“', () => {
    const r = parseMinutes('{"discussed":["- **Haushalt** besprochen", ""],"decisions":[{"text":"Budget 2027 beschlossen"}],"tasks":[{"title":"Angebot einholen","due":"2027-02-30","person":"ben"}]}', [{ id: 'u1', name: 'Ben' }]);
    expect(r).toEqual({ discussed: ['Haushalt besprochen'], decisions: ['Budget 2027 beschlossen'], open: [], tasks: [{ title: 'Angebot einholen', note: null, due: null, assigneeId: 'u1', assigneeName: 'Ben' }] });
    expect(parseMinutes('kein JSON', [])).toEqual({ discussed: [], decisions: [], open: [], tasks: [] });
  });

  it('ADR 0313: Protokoll-Assistent – Termin, Vorschau, Notiz mit Inhalten am Termin', async () => {
    const p = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.project;
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: [...new Set([...p.tools, 'events', 'docs'])] } })).status).toBe(200);
    const ev = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Vorbereitungstreffen', when: { allDay: true, startDay: '2027-01-20' } })).status).toBe(201);
    answer = JSON.stringify({ discussed: ['Standplan steht.'], decisions: ['Wir nehmen Halle 2.'], open: ['Wer macht den Abbau?'], tasks: [{ title: 'Flyer bestellen', due: '2027-01-30' }] });
    const before = got.length;
    const r = await as(ana).post(`/api/projects/${pid}/ai/minutes`, { eventId: ev, text: 'Stichpunkte: Standplan ok, Halle 2, Flyer bis Ende Januar. STICHPUNKT-GEHEIM' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ discussed: ['Standplan steht.'], decisions: ['Wir nehmen Halle 2.'], open: ['Wer macht den Abbau?'], tasks: [{ title: 'Flyer bestellen', due: '2027-01-30' }] });
    expect(got.length).toBe(before + 1);
    expect(got[got.length - 1]!.body.messages[1]!.content).toContain('Vorbereitungstreffen (2027-01-20)');
    // nothing created yet
    expect((await as(ana).get(`/api/projects/${pid}/links?kind=event&id=${ev}`)).data.items).toHaveLength(0);
    expect((await as(ana).post(`/api/projects/${pid}/ai/minutes`, { eventId: randomUUID(), text: 'x'.repeat(30) })).status).toBe(404);
    expect((await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'x', minutes: { discussed: ['a'], decisions: [], tasks: [], open: [] } })).status).toBe(400);
    const id = randomUUID();
    const page = await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id, title: 'Vorbereitungstreffen', noteDate: '2027-01-20', eventId: ev, minutes: { discussed: r.data.discussed, decisions: r.data.decisions, tasks: ['Flyer bestellen (fällig 30.01.2027)'], open: r.data.open } });
    expect(page.status).toBe(201);
    const md = await (await app.request(`/api/pages/${id}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    for (const x of ['## Besprochen', '- Standplan steht.', '## Entscheidungen', '- Wir nehmen Halle 2.', '## Aufgaben', '- Flyer bestellen (fällig 30.01.2027)', '## Offene Fragen', '- Wer macht den Abbau?']) expect(md).toContain(x);
    expect(((await as(ana).get(`/api/projects/${pid}/links?kind=event&id=${ev}`)).data.items as { kind: string; id: string }[]).some((l) => l.kind === 'page' && l.id === id)).toBe(true);
    expect(JSON.stringify((await client(app, admin).get(`/api/admin/audit?action=ai.minutes`)).data)).not.toContain('STICHPUNKT-GEHEIM');
  });

  it('Aufgabenvorschläge; Richtlinie schaltet ab', async () => {
    answer = '[{"title":"Standfläche reservieren","note":"bis Ende Januar"},{"title":"Personal planen"}]';
    expect((await as(ben).post(`/api/projects/${pid}/ai/tasks`, { goal: 'zu kurz' })).status).toBe(400);
    const r = await as(ben).post(`/api/projects/${pid}/ai/tasks`, { goal: 'Wir stellen im März auf einer Fachmesse aus.' });
    expect(r.data.tasks).toEqual([{ title: 'Standfläche reservieren', note: 'bis Ende Januar' }, { title: 'Personal planen', note: null }]);
    const pol = (await client(app, admin).get(`/api/workspaces/${ws}/policies`)).data;
    expect((await client(app, admin).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: pol.version, policies: { ai: false } })).status).toBe(200);
    expect((await as(ben).get(`/api/projects/${pid}/ai`)).data.enabled).toBe(false);
    expect((await as(ben).post(`/api/projects/${pid}/ai/summary`, {})).status).toBe(403);
  });
});
