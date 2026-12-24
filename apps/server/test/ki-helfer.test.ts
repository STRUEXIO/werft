import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { parseAgenda } from '../src/modules/ai/agenda.js';
import { countFields } from '../src/modules/ai/formEval.js';
import { parseHealth } from '../src/modules/ai/status.js';
import { parsePlan } from '../src/modules/ai/plan.js';
import { xlsx } from '../src/platform/xlsx.js';
import { readCsv, readXlsx, serialDay } from '../src/platform/xlsxRead.js';

type User = { cookie: string; id: string };
type Req = { model?: string; messages: { role: string; content: unknown }[] };
type Entry = { id: string; title: string; body: string; kind: string; aiPeriod?: string | null; links?: { kind: string; title: string }[] };

it('Auswertung zählt selbst; Einschätzung, Tagesordnung und Plan werden geprüft (ADR 0329)', () => {
  const f = countFields(
    [
      { key: 'note', label: 'Note', kind: 'choice', required: false, options: ['gut', 'mittel'] },
      { key: 'zahl', label: 'Teilnehmende', kind: 'number', required: false },
      { key: 'mail', label: 'Mail', kind: 'email', required: false, role: 'email' },
      { key: 'ok', label: 'Wieder dabei', kind: 'check', required: false },
    ] as never,
    [{ note: 'gut', zahl: '10', mail: 'a@b.de', ok: true }, { note: 'gut', zahl: '20', ok: false }, { note: 'mittel' }],
  );
  expect(f.map((x) => x.key)).toEqual(['note', 'zahl', 'ok']);
  expect(f[0]!.counts).toEqual([{ value: 'gut', n: 2 }, { value: 'mittel', n: 1 }]);
  expect(f[1]).toMatchObject({ avg: 15, min: 10, max: 20, answered: 2 });
  expect(f[2]!.counts).toEqual([{ value: 'ja', n: 1 }, { value: 'nein', n: 1 }]);
  expect(parseHealth('{"kind":"gruen","note":"x"}')).toBeNull();
  expect(parseHealth('Hier: {"kind":"at_risk","note":"Flyer hängen.","reasons":["- überfällig"]}')).toEqual({ kind: 'at_risk', note: 'Flyer hängen.', reasons: ['überfällig'] });
  const refs = [{ kind: 'topic', id: 't1', title: 'Standbau' }];
  expect(parseAgenda('[{"title":"Standbau klären","minutes":15,"ref":1},{"title":"x","minutes":999,"ref":7}]', refs)).toEqual([{ title: 'Standbau klären', note: null, minutes: 15, ref: refs[0] }, { title: 'x', note: null, minutes: null, ref: null }]);
  const p = parsePlan('{"lists":[{"name":"Vorbereitung","tasks":[{"title":"Stand buchen","due":"2027-01-10","milestone":true},{"title":"Zu spät","due":"2099-01-01"}]},{"name":"Leer","tasks":[]}],"events":[{"title":"Messe","day":"2027-03-14","time":"25:00"}]}', '2026-12-11', '2027-03-14');
  expect(p.lists).toEqual([{ name: 'Vorbereitung', tasks: [{ title: 'Stand buchen', note: null, due: '2027-01-10', milestone: true }, { title: 'Zu spät', note: null, due: null, milestone: false }] }]);
  expect(p.events).toEqual([{ title: 'Messe', day: '2027-03-14', time: null }]);
});

/**
 * ADR 0329: weitere KI-Helfer – Projektstand einschätzen, Antwortentwurf im Eingang, Dateien verstehen,
 * Formular-Auswertung, Agenda, Projektplan; Hinweise im KI-Journal nur, wenn es läuft und alle Lesenden das sehen.
 */
dbDescribe('KI-Helfer', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ana: User, ben: User, w1: string, pid: string;
  let server: Server;
  const got: Req[] = [];
  const as = (u: User) => client(app, u.cookie);
  const sysOf = (r: Req) => String(r.messages[0]!.content);
  const userOf = (r: Req) => String(r.messages.at(-1)!.content);
  const entries = async (u: User, p = pid) => (await as(u).get(`/api/projects/${p}/journal`)).data.items as Entry[];
  const answer = (r: Req): string => {
    const sys = sysOf(r);
    if (/schätzt den Stand eines Projekts/.test(sys)) return JSON.stringify({ kind: 'at_risk', note: 'Die Flyer sind überfällig, der Stand ist gebucht.', reasons: ['Flyer überfällig'] });
    if (/entwirfst eine Antwort/.test(sys)) return 'Hallo Paula,\nder Stand ist in Halle 2. [bitte ergänzen]\nViele Grüße\nana';
    if (/Fasse das Dokument/.test(sys)) return '- Der Förderbescheid gewährt 5.000 €.\n- Frist: Verwendungsnachweis bis 30.06.2027';
    if (/Beantworte die Frage nur aus dem Dokument/.test(sys)) return 'Bis zum 30.06.2027 (Abschnitt 3).';
    if (/Lies aus dem Dokument die Aufgaben/.test(sys)) return JSON.stringify([{ title: 'Verwendungsnachweis einreichen', note: 'Abschnitt 3', due: '2027-06-30', person: null }]);
    if (/wertest Einreichungen eines Formulars/.test(sys)) return JSON.stringify({ summary: 'Die meisten fanden den Workshop gut.', points: [{ text: 'Mehr Pausen gewünscht', n: 2 }], wishes: ['Längere Mittagspause'] });
    if (/Tagesordnung/.test(sys)) return JSON.stringify([{ title: 'Rückblick', minutes: 10 }, { title: 'Standbau entscheiden', minutes: 20, ref: 1 }]);
    if (/Plan für ein neues Projekt/.test(sys)) return JSON.stringify({ lists: [{ name: 'Vorbereitung', tasks: [{ title: 'Stand buchen', due: addDays(todayIn('Europe/Berlin'), 10), milestone: true }, { title: 'Flyer drucken' }] }], events: [] });
    return 'OK';
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    w1 = s.workspaceId;
    ana = await inviteNewUser(app, admin, w1, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, w1, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'Spielemesse' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['journal', 'docs', 'files', 'intake', 'events', 'talk', 'approvals'] } });
    server = createServer((req, res) => {
      if (req.method === 'GET' && req.url?.endsWith('/models')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'eigenes-modell' }, { id: 'text-embedding-4' }, { id: 'gpt-6-luna' }, { id: 'gpt-6.1-sol' }, { id: 'gpt-6.1-terra' }, { id: 'tts-2' }] }));
        return;
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const r = JSON.parse(body) as Req;
        got.push(r);
        res.setHeader('content-type', 'application/json');
        if (r.model === 'kaputt') {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: { message: 'The model `kaputt` does not exist' } }));
          return;
        }
        res.end(JSON.stringify({ choices: [{ message: { content: answer(r) } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    expect((await client(app, admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base, model: 'test-modell', apiKey: 'sk-x' })).status).toBe(200);
    await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'off', userIds: [], journal: true });
  });
  afterAll(() => server?.close());

  it('Projektstand: nur die Leitung; Hinweis im Journal erst, wenn das KI-Journal läuft – mit dem gespeicherten Stand', async () => {
    expect((await as(ana).get(`/api/projects/${pid}/ai`)).data).toMatchObject({ enabled: true, journal: false });
    expect((await as(ben).post(`/api/projects/${pid}/ai/health`, {})).status).toBe(403);
    const h = (await as(ana).post(`/api/projects/${pid}/ai/health`, {})).data;
    expect(h).toMatchObject({ kind: 'at_risk', note: 'Die Flyer sind überfällig, der Stand ist gebucht.', reasons: ['Flyer überfällig'] });
    // Journal aus: kein Eintrag, der Hinweis kann später nicht doppelt kommen
    const p0 = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p0.version, patch: { health: { kind: 'at_risk', note: h.note } } });
    expect((await as(ana).post(`/api/projects/${pid}/ai/results/${h.resultId}/journal`, {})).data).toEqual({ written: false });
    await as(ana).put(`/api/projects/${pid}/ai/journal`, { opId: op(), mode: 'off', events: true });
    expect((await as(ana).get(`/api/projects/${pid}/ai`)).data.journal).toBe(true);
    const h2 = (await as(ana).post(`/api/projects/${pid}/ai/health`, {})).data;
    const p1 = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p1.version, patch: { health: { kind: 'critical', note: 'Selbst angepasst.' } } });
    expect((await as(ben).post(`/api/projects/${pid}/ai/results/${h2.resultId}/journal`, {})).status).toBe(404);
    expect((await as(ana).post(`/api/projects/${pid}/ai/results/${h2.resultId}/journal`, {})).data).toEqual({ written: true });
    expect((await as(ana).post(`/api/projects/${pid}/ai/results/${h2.resultId}/journal`, {})).data).toEqual({ written: false });
    const e = (await entries(ben)).find((x) => x.title === 'Projektstand: Kritisch')!;
    expect(e.body).toMatch(/Selbst angepasst\./);
    expect(e.body).toMatch(/bestätigt von ana/);
  });

  it('Antwortentwurf: Verlauf ohne interne Notizen, passende Notiz als Hintergrund, nichts gesendet', async () => {
    const item = (await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: randomUUID(), subject: 'Frage zum Messestand', body: 'Wo ist euer Messestand?', senderName: 'Paula', senderEmail: 'paula@kunde.test' })).data;
    await as(ana).post(`/api/intake/${item.id}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'GEHEIM: Budget knapp' });
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), id: randomUUID(), title: 'Messestand Infos', text: 'Unser Messestand ist in Halle 2, Stand 14.' });
    got.length = 0;
    const r = await as(ana).post(`/api/intake/${item.id}/ai/reply`, { tone: 'friendly' });
    expect(r.status).toBe(200);
    expect(r.data.text).toMatch(/Hallo Paula/);
    expect(r.data.used.map((u: { title: string }) => u.title)).toEqual(['Messestand Infos']);
    const sent = userOf(got[0]!);
    expect(sent).toMatch(/Wo ist euer Messestand\?/);
    expect(sent).toMatch(/Halle 2, Stand 14/);
    expect(sent).not.toMatch(/GEHEIM|paula@kunde\.test/);
    const msgs = (await as(ana).get(`/api/intake/${item.id}`)).data.messages as { direction: string }[];
    expect(msgs.filter((m) => m.direction === 'out')).toHaveLength(0);
  });

  it('Dateien verstehen: Zusammenfassung, Frage, Aufgaben; Journal mit Link zur Datei', async () => {
    const up = await Promise.resolve(
      app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('Bescheid.txt'), 'x-werft-upload': '1' }, body: 'Förderbescheid\n\n3. Der Verwendungsnachweis ist bis 30.06.2027 einzureichen. Zuwendung 5.000 €.' }),
    ).then((x) => x.json());
    const fid = (up.id ?? up.file?.id) as string;
    got.length = 0;
    const sum = (await as(ben).post(`/api/files/${fid}/ai`, { mode: 'summary' })).data;
    expect(sum.text).toMatch(/5\.000 €/);
    expect(userOf(got[0]!)).toMatch(/Verwendungsnachweis ist bis 30\.06\.2027/);
    expect((await as(ben).post(`/api/files/${fid}/ai`, { mode: 'ask' })).status).toBe(400);
    expect((await as(ben).post(`/api/files/${fid}/ai`, { mode: 'ask', question: 'Bis wann der Nachweis?' })).data.text).toMatch(/30\.06\.2027/);
    const tasks = (await as(ben).post(`/api/files/${fid}/ai`, { mode: 'tasks' })).data;
    expect(tasks.tasks).toMatchObject([{ title: 'Verwendungsnachweis einreichen', due: '2027-06-30' }]);
    expect((await as(ben).post(`/api/projects/${pid}/ai/results/${tasks.resultId}/journal`, { tasks: 1 })).data).toEqual({ written: true });
    expect((await as(ben).post(`/api/projects/${pid}/ai/results/${sum.resultId}/journal`, {})).data).toEqual({ written: true });
    const list = await entries(ana);
    expect(list.find((x) => x.title === 'Aufgaben aus „Bescheid.txt“')!.body).toMatch(/1 Aufgaben übernommen/);
    const s1 = list.find((x) => x.title === 'Zusammenfassung: Bescheid.txt')!;
    expect(s1.links!.map((l) => l.title)).toEqual(['Bescheid.txt']);
  });

  it('Formular-Auswertung: Zahlen von Werft, Freitext ohne Mail an die KI, Fakten im Journal', async () => {
    const fid = randomUUID();
    const f = (
      await as(ana).post(`/api/projects/${pid}/forms`, {
        opId: op(),
        id: fid,
        title: 'Feedback Workshop',
        fields: [
          { key: 'name', label: 'Name', kind: 'text', required: true, role: 'subject' },
          { key: 'mail', label: 'Mail', kind: 'email', required: false, role: 'email' },
          { key: 'note', label: 'Wie war es?', kind: 'choice', required: true, options: ['gut', 'mittel', 'schlecht'] },
          { key: 'text', label: 'Was können wir besser machen?', kind: 'long', required: false },
        ],
      })
    ).data;
    const opened = (await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.version, patch: { state: 'open' } })).data;
    const token = opened.token as string;
    const pub = client(app);
    for (const [n, note, text] of [['Lea', 'gut', 'Mehr Pausen bitte'], ['Max', 'gut', 'Mehr Pausen, sonst super'], ['Kim', 'mittel', '']])
      expect((await pub.post(`/api/f/${token}`, { submissionId: randomUUID(), answers: { name: n, mail: `${n}@x.test`, note, text } })).status).toBeLessThan(300);
    expect((await as(ben).post(`/api/forms/${fid}/ai/evaluate`, {})).status).toBe(403);
    got.length = 0;
    const ev = (await as(ana).post(`/api/forms/${fid}/ai/evaluate`, {})).data;
    expect(ev.total).toBe(3);
    expect(ev.fields.find((x: { key: string }) => x.key === 'note').counts).toEqual([{ value: 'gut', n: 2 }, { value: 'mittel', n: 1 }]);
    expect(ev.fields.some((x: { key: string }) => x.key === 'mail')).toBe(false);
    expect(ev.points).toEqual([{ text: 'Mehr Pausen gewünscht', n: 2 }]);
    const sent = userOf(got[0]!);
    expect(sent).toMatch(/Mehr Pausen bitte/);
    expect(sent).not.toMatch(/@x\.test/);
    expect((await as(ana).post(`/api/projects/${pid}/ai/results/${ev.resultId}/journal`, {})).data).toEqual({ written: true });
    const e = (await entries(ben)).find((x) => x.title.startsWith('Auswertung „Feedback Workshop“'))!;
    expect(e.title).toBe('Auswertung „Feedback Workshop“: 3 Einreichungen');
    expect(e.body).toMatch(/Wie war es\?: gut \(2\), mittel \(1\)/);
    expect(e.body).toMatch(/Mehr Pausen gewünscht \(2\)/);
    expect(e.body).not.toMatch(/Lea|Max|@x\.test/);
  });

  it('Agenda: aus offenen Themen, Entscheidungen und Fälligem; Verweise zeigen auf die Inhalte', async () => {
    await as(ben).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Standbau', body: 'Wer baut auf?', decisionNeeded: true });
    const ev = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Teamtreffen', when: { allDay: true, startDay: addDays(todayIn('Europe/Berlin'), 2) } });
    got.length = 0;
    const r = (await as(ana).post(`/api/projects/${pid}/ai/agenda`, { eventId: ev })).data;
    expect(userOf(got[0]!)).toMatch(/\[1\] Thema „Standbau“ – Entscheidung nötig/);
    expect(r.items).toEqual([{ title: 'Rückblick', note: null, minutes: 10, ref: null }, { title: 'Standbau entscheiden', note: null, minutes: 20, ref: { kind: 'topic', id: expect.any(String), title: 'Standbau' } }]);
  });

  it('Projektplan: Entwurf vor dem Anlegen, danach KI-Journal einschalten und Plan festhalten', async () => {
    const plan = (await as(ben).post(`/api/workspaces/${w1}/ai/plan`, { name: 'Sommerfest', description: 'Sommerfest für alle Mitglieder mit Grillen und Programm.', keyDate: addDays(todayIn('Europe/Berlin'), 60) })).data;
    expect(plan.lists[0]).toMatchObject({ name: 'Vorbereitung', tasks: [{ title: 'Stand buchen', milestone: true }, { title: 'Flyer drucken', milestone: false }] });
    expect(userOf(got.at(-1)!)).toMatch(/Sommerfest für alle Mitglieder/);
    const np = (await as(ben).post(`/api/workspaces/${w1}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    const list = (await as(ben).get(`/api/projects/${np.id}/snapshot`)).data.lists[0].id;
    const t = (await as(ben).post(`/api/projects/${np.id}/tasks`, { opId: op(), title: 'Stand buchen', listId: list })).data;
    await as(ben).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { milestone: true } });
    expect((await as(ana).post(`/api/projects/${pid}/ai/plan/note`, { resultId: plan.resultId, journal: 'weekly' })).status).toBe(404);
    const n = await as(ben).post(`/api/projects/${np.id}/ai/plan/note`, { resultId: plan.resultId, journal: 'weekly' });
    expect(n.data).toEqual({ written: true });
    expect((await as(ben).get(`/api/projects/${np.id}/ai/journal`)).data).toMatchObject({ mode: 'weekly' });
    const [e] = await entries(ben, np.id);
    expect(e).toMatchObject({ title: 'Projektplan mit KI angelegt' });
    expect(e!.body).toMatch(/1 Aufgaben, 1 Meilensteine/);
    expect(e!.body).toMatch(/Meilensteine: Stand buchen/);
    expect((await as(ben).post(`/api/projects/${np.id}/ai/plan/note`, { resultId: plan.resultId })).data).toEqual({ written: false });
  });

  it('ADR 0336: Projektplan mit angehängten Dateien – Excel mit allen Blättern, CSV, Text; nur die eigene Person, abgelaufen = neu anhängen', async () => {
    const up = (u: User, name: string, body: Uint8Array) => app.request(`/api/workspaces/${w1}/ai/plan/material`, { method: 'POST', headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' }, body: body as unknown as BodyInit });
    const book = xlsx([
      { name: 'Vorbereitung', header: true, rows: [['Aufgabe', 'Termin', 'Wer'], ['Halle reservieren', '15.01.2026', 'Anna'], ['Jury anfragen', '01.02.2026', null]] },
      { name: 'Wettbewerbstag', rows: [['Aufbau', 'morgens'], ['Siegerehrung', 'nachmittags']] },
    ]);
    const r1 = await up(ben, 'Jugend forscht 2026.xlsx', book);
    expect(r1.status).toBe(201);
    const m1 = (await r1.json()) as { id: string; kind: string; sheets: number; rows: number };
    expect(m1).toMatchObject({ kind: 'table', sheets: 2, rows: 5 });
    const r2 = await up(ben, 'Ablauf.txt', new TextEncoder().encode('Ablauf Regionalwettbewerb: Anmeldung bis Januar, Wettbewerb im Februar.'));
    const m2 = (await r2.json()) as { id: string; kind: string };
    expect(m2.kind).toBe('text');
    expect((await up(ben, 'alt.xls', new Uint8Array([1, 2, 3]))).status).toBe(422);
    expect((await up(ben, 'leer.csv', new Uint8Array())).status).toBe(400);
    // nur mit angehängten Dateien geht es auch ohne Beschreibung
    expect((await as(ben).post(`/api/workspaces/${w1}/ai/plan`, { name: 'Jugend forscht 2027', description: '' })).status).toBe(400);
    const plan = await as(ben).post(`/api/workspaces/${w1}/ai/plan`, { name: 'Jugend forscht 2027', description: '', materialIds: [m1.id, m2.id] });
    expect(plan.status).toBe(200);
    const prompt = userOf(got.at(-1)!);
    expect(prompt).toMatch(/Anhang: Jugend forscht 2026\.xlsx/);
    expect(prompt).toMatch(/Tabellenblatt „Wettbewerbstag“/);
    expect(prompt).toMatch(/Halle reservieren\t15\.01\.2026\tAnna/);
    expect(prompt).toMatch(/Anhang: Ablauf\.txt/);
    expect(String(got.at(-1)!.messages[0]!.content)).toMatch(/Angehängt sind Unterlagen/);
    // fremde Anhänge zählen nicht
    expect((await as(ana).post(`/api/workspaces/${w1}/ai/plan`, { name: 'X', description: '', materialIds: [m1.id] })).status).toBe(422);
    expect(readCsv('a;b\n"x;y";2\n\n')).toEqual([['a', 'b'], ['x;y', '2']]);
    expect(serialDay(46037)).toBe('2026-01-15');
    expect(readXlsx(book)[0]!.rows[1]).toEqual(['Halle reservieren', '15.01.2026', 'Anna']);
  });

  it('ADR 0330: Modelle je Funktion – eigenes Modell oder Rückfall aufs Standardmodell; jedes Modell wird beim Speichern geprüft', async () => {
    const adm = client(app, admin);
    const cfg = (await adm.get('/api/admin/integrations/ai')).data;
    expect(cfg.models).toEqual({});
    const put = (models?: Record<string, string>) => adm.put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: cfg.baseUrl, model: 'test-modell', ...(models ? { models } : {}) });
    const n = got.length;
    const r = await put({ routine: 'mini', planning: 'gross', writing: '  ', reading: 'test-modell' });
    expect(r.status).toBe(200);
    expect(r.data.models).toEqual({ routine: 'mini', planning: 'gross' });
    expect(got.slice(n).map((x) => x.model).sort()).toEqual(['gross', 'mini', 'test-modell']);
    expect((await as(ana).get(`/api/projects/${pid}/ai`)).data.models).toEqual({ assistant: 'test-modell', reading: 'test-modell', writing: 'test-modell', planning: 'gross', routine: 'mini' });
    const h = (await as(ana).post(`/api/projects/${pid}/ai/health`, {})).data;
    expect(h.model).toBe('gross');
    expect(got.at(-1)!.model).toBe('gross');
    // ein falsches Modell: nichts gespeichert, die Meldung nennt das Modell
    const bad = await put({ routine: 'kaputt' });
    expect(bad.status).toBe(502);
    expect(bad.data.message).toMatch(/^Modell „kaputt“: /);
    expect((await adm.get('/api/admin/integrations/ai')).data.models).toEqual({ routine: 'mini', planning: 'gross' });
    // ADR 0331: Modelle abrufen – nur Text-Modelle, bekannte zuerst; nur Instanz-Admins
    const listed = await adm.post('/api/admin/integrations/ai/models', { kind: 'openai', baseUrl: cfg.baseUrl });
    expect(listed.data).toEqual({ models: ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'eigenes-modell'] });
    expect((await as(ana).post('/api/admin/integrations/ai/models', { kind: 'openai', baseUrl: cfg.baseUrl })).status).toBe(403);
    expect((await adm.post('/api/admin/integrations/ai/models', { kind: 'azure', baseUrl: cfg.baseUrl })).data).toEqual({ models: [], unsupported: true });
    // ohne Angabe: alle Funktionen nutzen wieder das Standardmodell
    expect((await put()).data.models).toEqual({});
    expect((await as(ana).post(`/api/projects/${pid}/ai/health`, {})).data.model).toBe('test-modell');
  });
});
