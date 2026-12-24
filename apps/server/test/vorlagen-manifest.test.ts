import { beforeAll, describe, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { CATALOG } from '../src/modules/blueprints/catalog.js';
import { validateBlueprint } from '../src/modules/blueprints/service.js';

/**
 * 0.98.0 (ADR 0098): Manifest-Erweiterungen – Labels, eigene Felder, Abschnitte, Priorität/Wiederholung, geteilte
 * Ansichten und Gesprächsentwürfe. Schlüssel werden auf neue IDs abgebildet; Gespräche ohne nachgebildete Verläufe.
 */
type User = { cookie: string; id: string };
const bp = (key: string) => structuredClone(CATALOG.find((b) => b.key === key)!);

describe('Manifest-Erweiterungen – Prüfung', () => {
  it('unbekannte Labels, Felder, Abschnitte und ungültige Werte werden erkannt', () => {
    const t25 = bp('T25');
    t25.tasks[0]!.labels = ['gibtsnicht'];
    expect(() => validateBlueprint(t25)).toThrow(/unbekanntes Label/);
    const a = bp('T25');
    a.tasks[0]!.fields = { kanal: 'fax' };
    expect(() => validateBlueprint(a)).toThrow(/ungültiger Wert für Feld kanal/);
    const b = bp('T25');
    b.tasks[0]!.section = 'nirgends';
    expect(() => validateBlueprint(b)).toThrow(/unbekannter Abschnitt/);
    const c = bp('T25');
    c.views[0]!.filters.field = 'kanal:fax';
    expect(() => validateBlueprint(c)).toThrow(/nur auf Auswahlwerte/);
    const d = bp('T25');
    d.topics = [{ key: 'x', title: 'Thema', body: '' }];
    expect(() => validateBlueprint(d)).toThrow(/ohne Werkzeug „Gespräche“/);
    const e = bp('T49');
    e.fields = [{ key: 'auswahl', name: 'Auswahl', kind: 'select' }];
    expect(() => validateBlueprint(e)).toThrow(/Auswahlwerte/);
  });
});

dbDescribe('Manifest-Erweiterungen – Installation (0.98.0)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('T25: Feld „Kanal“ mit Wert, Abschnitte, Wiederholung, geteilte Ansicht mit Feld-ID; Vorschau zählt mit', async () => {
    const plan = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T25/plan`, {})).data;
    expect(plan.counts).toMatchObject({ fields: 1, views: 1, sections: 2, labels: 0, topics: 0 });
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T25/install`, { opId: op(), name: 'Redaktion', anchors: {}, roles: { redaktion: ben.id }, modules: [] });
    expect(r.status).toBe(201);
    const pid = r.data.id;
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.fields).toHaveLength(1);
    const kanal = snap.fields[0];
    expect(kanal).toMatchObject({ name: 'Kanal', kind: 'select' });
    expect(kanal.options.map((o: { id: string }) => o.id)).toEqual(['blog', 'newsletter', 'social']);
    expect(snap.sections.map((s: { name: string }) => s.name)).toEqual(['Dieser Monat', 'Später']);
    const tasks = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; sectionId: string | null; fields: Record<string, unknown>; repeat: unknown }[];
    const beitrag = tasks.find((t) => t.title === 'Beitrag: Thema eintragen')!;
    expect(beitrag.fields).toEqual({ [kanal.id]: 'blog' });
    expect(beitrag.sectionId).toBe(snap.sections[0].id);
    expect(tasks.find((t) => t.title.startsWith('Themen für'))!.repeat).toEqual({ unit: 'month', interval: 1, basis: 'due' });
    // Ansicht: für alle geteilt, Eigentum der anlegenden Person, Feldfilter mit neuer ID
    for (const u of [ana, ben]) {
      const views = (await as(u).get(`/api/projects/${pid}/views`)).data.items as { name: string; shared: boolean; filters: Record<string, unknown>; mine: boolean }[];
      expect(views).toHaveLength(1);
      expect(views[0]).toMatchObject({ name: 'Newsletter', shared: true, filters: { field: `${kanal.id}:newsletter`, done: false, sort: 'due' } });
      expect(views[0]!.mine).toBe(u === ana);
    }
  });

  it('T49: Labels an Ansicht gebunden; Gesprächsentwurf der anlegenden Person ohne Antworten, als Entscheidung markiert', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T49/install`, { opId: op(), name: 'Anfragen', anchors: {}, roles: {}, modules: [] });
    const pid = r.data.id;
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.labels.map((l: { name: string; color: string }) => [l.name, l.color])).toEqual([
      ['Dringend', 'red'],
      ['Rückfrage offen', 'amber'],
    ]);
    const dringend = snap.labels.find((l: { name: string }) => l.name === 'Dringend').id;
    const views = (await as(ana).get(`/api/projects/${pid}/views`)).data.items;
    expect(views[0].filters).toMatchObject({ label: dringend, done: false });
    const topics = (await as(ana).get(`/api/projects/${pid}/topics`)).data.items as { title: string; authorId: string; replyCount: number; decisionNeeded: boolean }[];
    expect(topics).toHaveLength(1);
    expect(topics[0]).toMatchObject({ title: 'Antwortbausteine abstimmen', authorId: ana.id, replyCount: 0, decisionNeeded: true });
  });

  it('T05: Label an Aufgabe, wöchentliche Vorbereitung; Entwurf nur im Projekt', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T05/install`, { opId: op(), name: 'Jour fixe', anchors: {}, roles: {}, modules: [] });
    const pid = r.data.id;
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    const beschluss = snap.labels.find((l: { name: string }) => l.name === 'Beschluss').id;
    const tasks = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; labelIds: string[]; repeat: unknown }[];
    expect(tasks.find((t) => t.title.startsWith('Offene Beschlüsse'))!.labelIds).toEqual([beschluss]);
    expect(tasks.find((t) => t.title.startsWith('Agenda'))!.repeat).toMatchObject({ unit: 'week', basis: 'done' });
    const topics = (await as(ben).get(`/api/projects/${pid}/topics`)).status;
    expect(topics).toBe(404); // Ben ist kein Mitglied – der Entwurf gehört zum Projekt, nicht zur Arbeitsgruppe
  });
});
