import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { randomUUID } from 'node:crypto';
import { duePeriod, titleOf } from '../src/modules/ai/journal.js';

type User = { cookie: string; id: string };
type Req = { messages: { role: string; content: unknown }[] };
type Entry = { id: string; title: string; body: string; bodyDoc: unknown; authorId: string | null; internal: boolean; aiPeriod?: string | null; occurredOn: string; kind: string; links?: { kind: string; title: string }[] };

describe('KI-Journal: fälliger Zeitraum', () => {
  it('täglich ab 6 Uhr der Vortag, wöchentlich die Vorwoche (Mo–So)', () => {
    expect(duePeriod('daily', '2026-12-10', 5)).toBeNull();
    expect(duePeriod('daily', '2026-12-10', 6)).toEqual({ key: 'day:2026-12-09', from: '2026-12-09', to: '2026-12-09', kind: 'day' });
    expect(duePeriod('weekly', '2026-12-10', 8)).toEqual({ key: 'week:2026-11-30', from: '2026-11-30', to: '2026-12-06', kind: 'week' });
    expect(duePeriod('weekly', '2026-12-07', 7)?.key).toBe('week:2026-11-30');
    expect(duePeriod('off', '2026-12-10', 12)).toBeNull();
    expect(titleOf({ key: 'week:2026-11-30', from: '2026-11-30', to: '2026-12-06', kind: 'week' }, 'de')).toBe('Wochenzusammenfassung 30.11.2026 – 06.12.2026');
    expect(titleOf({ key: 'manual:x', from: '2026-12-10', to: '2026-12-10', kind: 'day' }, 'de')).toBe('Zwischenstand 10.12.2026');
  });
});

/**
 * ADR 0326: KI-Journal – die Projektleitung schaltet Tages- oder Wochenzusammenfassungen ein (nur wenn die Instanz es
 * erlaubt); die Liste kommt aus dem Aktivitätsverlauf, nur mit dem, was alle Lesenden sehen; Aufgaben sind verlinkt;
 * die KI schreibt nur die Einleitung; je Zeitraum höchstens ein Eintrag, leere Zeiträume ohne Eintrag.
 */
dbDescribe('KI-Journal', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ana: User, ben: User, w1: string, pid: string;
  let server: Server;
  const got: Req[] = [];
  const as = (u: User) => client(app, u.cookie);
  const entries = async (u: User) => (await as(u).get(`/api/projects/${pid}/journal`)).data.items as Entry[];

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
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['journal', 'docs', 'approvals'] } });
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const t = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Messestand planen', listId: list })).data;
    await as(ben).post(`/api/tasks/${t.id}/comments`, { opId: op(), body: 'Strom ist bestellt.' });
    const done = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Flyer drucken', listId: list })).data;
    const doneStatus = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses.find((x: { category: string }) => x.category === 'done').id;
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { statusId: doneStatus } });
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Standplan', text: 'Halle 2' });
    // privater Bereich von Ana: Ben sieht ihn nicht – also auch nicht im Journal
    const priv = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Für mich', private: true })).data.id;
    const privList = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Merken', areaId: priv })).data.id;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geheimes Budget', listId: privList });

    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got.push(JSON.parse(body) as Req);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'Der Messestand stand im Mittelpunkt, die Flyer sind fertig.' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    expect((await client(app, admin).put('/api/admin/integrations/ai', { opId: op(), kind: 'openai', baseUrl: base, model: 'test-modell', apiKey: 'sk-x' })).status).toBe(200);
  });
  afterAll(() => server?.close());

  it('standardmäßig aus; einschalten nur mit Freigabe der Instanz und nur durch die Projektleitung', async () => {
    expect((await as(ana).get(`/api/projects/${pid}/ai/journal`)).data).toEqual({ allowed: false, mode: 'off', events: false, canManage: true });
    expect((await as(ana).put(`/api/projects/${pid}/ai/journal`, { opId: op(), mode: 'daily' })).status).toBe(403);
    const on = await client(app, admin).put('/api/admin/assistant', { opId: op(), mode: 'off', userIds: [], journal: true });
    expect(on.data).toMatchObject({ journal: true });
    expect((await as(ben).get(`/api/projects/${pid}/ai/journal`)).data).toEqual({ allowed: true, mode: 'off', events: false, canManage: false });
    expect((await as(ben).put(`/api/projects/${pid}/ai/journal`, { opId: op(), mode: 'daily' })).status).toBe(403);
    expect((await as(ana).put(`/api/projects/${pid}/ai/journal`, { opId: op(), mode: 'daily' })).data).toMatchObject({ mode: 'daily' });
  });

  it('„Jetzt zusammenfassen“: verlinkte Liste ohne Privates, KI schreibt nur die Einleitung', async () => {
    got.length = 0;
    expect((await as(ben).post(`/api/projects/${pid}/ai/journal/run`, { opId: op(), period: 'day' })).status).toBe(403);
    const r = await as(ana).post(`/api/projects/${pid}/ai/journal/run`, { opId: op(), period: 'day' });
    expect(r.data).toEqual({ written: true });
    expect(got).toHaveLength(1);
    const prompt = String(got[0]!.messages.at(-1)!.content);
    expect(prompt).toMatch(/Messestand planen/);
    expect(prompt).not.toMatch(/Geheimes Budget/);
    const [e] = await entries(ben);
    expect(e).toMatchObject({ authorId: null, internal: true, kind: 'update' });
    expect(e!.title).toMatch(/^Zwischenstand /);
    expect(e!.aiPeriod).toMatch(/^manual:/);
    expect(e!.body).toMatch(/Der Messestand stand im Mittelpunkt/);
    expect(e!.body).toMatch(/Erledigte Aufgaben \(1\)/);
    expect(e!.body).toMatch(/Flyer drucken/);
    expect(e!.body).toMatch(/Neue Aufgaben/);
    expect(e!.body).toMatch(/Standplan/);
    expect(e!.body).not.toMatch(/Geheimes Budget/);
    expect(JSON.stringify(e!.bodyDoc)).toMatch(/"href":"\/a\/[A-Z0-9]+-\d+"/);
    expect(e!.links!.map((l) => l.title)).toEqual(expect.arrayContaining(['Flyer drucken', 'Messestand planen', 'Standplan']));
  });

  it('stündlich: der Vortag genau einmal, leere Zeiträume ohne Eintrag', async () => {
    const { runAiJournal } = await import('../src/modules/ai/journal.js');
    const { config } = await import('../src/app/config.js');
    const today = todayIn(config.timeZone);
    // morgen Mittag: fällig ist heute
    const tomorrow = new Date(`${addDays(today, 1)}T11:00:00Z`);
    expect(await runAiJournal(tomorrow)).toBe(1);
    expect(await runAiJournal(tomorrow)).toBe(0);
    const daily = (await entries(ana)).filter((x) => x.aiPeriod === `day:${today}`);
    expect(daily).toHaveLength(1);
    expect(daily[0]!.title).toMatch(/^Tageszusammenfassung /);
    expect(daily[0]!.occurredOn).toBe(today);
    // übermorgen: morgen ist nichts passiert
    const before = (await entries(ana)).length;
    expect(await runAiJournal(new Date(`${addDays(today, 2)}T11:00:00Z`))).toBe(0);
    expect((await entries(ana)).length).toBe(before);
  });

  it('ausgeschaltet: kein Eintrag mehr; die Leitung kann KI-Einträge bearbeiten', async () => {
    expect((await as(ana).put(`/api/projects/${pid}/ai/journal`, { opId: op(), mode: 'off' })).data).toMatchObject({ mode: 'off' });
    const { runAiJournal } = await import('../src/modules/ai/journal.js');
    expect(await runAiJournal(new Date(Date.now() + 5 * 86_400_000))).toBe(0);
    const [e] = await entries(ana);
    const full = (await as(ana).get(`/api/journal/${e!.id}`)).data;
    const x = full.entry ?? full;
    expect((await as(ben).patch(`/api/journal/${e!.id}`, { opId: op(), expectedVersion: x.version, title: 'Neu' })).status).toBe(403);
  });
  it('je Entscheidung und Meilenstein sofort ein Eintrag (ADR 0328) – nicht rückwirkend, nichts Privates, einmal', async () => {
    const { runAiMoments } = await import('../src/modules/ai/journal.js');
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    // schon vorher entschieden: kommt nicht rückwirkend
    const old = (await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), question: 'Alte Frage?', responsibleId: ana.id })).data;
    await as(ana).post(`/api/decisions/${old.id}/record`, { opId: op(), expectedVersion: old.version, text: 'Schon erledigt' });
    expect((await as(ana).put(`/api/projects/${pid}/ai/journal`, { opId: op(), mode: 'off', events: true })).data).toMatchObject({ mode: 'off', events: true });
    expect(await runAiMoments()).toBe(0);

    got.length = 0;
    const d = (await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), question: 'Welche Halle nehmen wir?', context: 'Halle 2 oder 3', responsibleId: ana.id })).data;
    expect((await as(ana).post(`/api/decisions/${d.id}/record`, { opId: op(), expectedVersion: d.version, text: 'Halle 2', rationale: 'Näher am Eingang.' })).status).toBe(200);
    const m = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standaufbau fertig', listId: list })).data;
    const mm = (await as(ben).patch(`/api/tasks/${m.id}`, { opId: op(), expectedVersion: m.version, patch: { milestone: true } })).data;
    const doneStatus = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.statuses.find((x: { category: string }) => x.category === 'done').id;
    await as(ben).patch(`/api/tasks/${m.id}`, { opId: op(), expectedVersion: mm.version, patch: { statusId: doneStatus } });
    // normale Aufgabe erledigt: kein Eintrag
    const n = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Kleinkram', listId: list })).data;
    await as(ben).patch(`/api/tasks/${n.id}`, { opId: op(), expectedVersion: n.version, patch: { statusId: doneStatus } });
    // privater Bereich: Meilenstein dort bleibt außen vor
    const priv = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists.find((l: { name: string }) => l.name === 'Merken').id;
    const pm = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geheimer Meilenstein', listId: priv })).data;
    const pm2 = (await as(ana).patch(`/api/tasks/${pm.id}`, { opId: op(), expectedVersion: pm.version, patch: { milestone: true } })).data;
    await as(ana).patch(`/api/tasks/${pm.id}`, { opId: op(), expectedVersion: pm2.version, patch: { statusId: doneStatus } });

    expect(await runAiMoments()).toBe(2);
    expect(await runAiMoments()).toBe(0);
    const list2 = await entries(ben);
    const dec = list2.find((x) => x.aiPeriod?.startsWith('moment:') && x.kind === 'decision')!;
    expect(dec.title).toBe('Entschieden: Welche Halle nehmen wir?');
    expect(dec.links!.map((l) => l.title)).toEqual(['Welche Halle nehmen wir?']);
    const ms = list2.find((x) => x.title.startsWith('Meilenstein erreicht'))!;
    expect(ms).toMatchObject({ title: 'Meilenstein erreicht: Standaufbau fertig', kind: 'update', internal: true, authorId: null });
    expect(JSON.stringify(ms.bodyDoc)).toMatch(/"href":"\/a\/[A-Z0-9]+-\d+"/);
    expect(JSON.stringify(list2)).not.toMatch(/Geheimer Meilenstein|Alte Frage|Kleinkram/);
    expect(String(got.find((g) => String(g.messages[0]!.content).includes('entschieden wurde'))!.messages.at(-1)!.content)).toMatch(/Begründung: Näher am Eingang\./);
  });
});
