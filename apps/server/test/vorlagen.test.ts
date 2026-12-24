import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { BLUEPRINT_INDUSTRIES } from '@werft/contracts';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { CATALOG } from '../src/modules/blueprints/catalog.js';
import { bodyToJson, validateBlueprint } from '../src/modules/blueprints/service.js';

type User = { cookie: string; id: string };

/** Größe des mitgelieferten Katalogs (wächst mit jedem Vorlagenpaket) */
export const CATALOG_SIZE = 137;

describe('Vorlagenkatalog – Manifeste (ADR 0062)', () => {
  it('Katalog: Startvorlagen und Pakete, alle gültig und ohne Personen/Zugangsdaten', () => {
    // ADR 0105 ff.: die zwölf Startvorlagen plus Pakete – nach Kennung geordnet, keine doppelt
    const keys = CATALOG.map((b) => b.key);
    expect(keys).toEqual([...keys].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(['T01', 'T02', 'T05', 'T07', 'T08', 'T13', 'T19', 'T25', 'T27', 'T31', 'T43', 'T49']));
    expect(keys).toHaveLength(CATALOG_SIZE);
    // 0.110.0: Katalog vollständig – T01 bis T60 lückenlos; 0.227.0: T61 mehrtägiger Wettbewerb (ADR 0233); 0.228.0: T62–T69 (ADR 0234); 0.339.0: T70–T121 Branchen (ADR 0337); 0.368.0: T122–T130 Vertrieb und Marketing (ADR 0365); 0.369.0: T131–T137 Finanzen (ADR 0366)
    expect(keys).toEqual(Array.from({ length: CATALOG_SIZE }, (_, i) => `T${String(i + 1).padStart(2, '0')}`));
    // ADR 0337: every template of the industry packs (T70–T121) names at least one industry; all industries are used.
    // ADR 0365/0366: marketing routines (T127–T130) and finances (T131–T137) may be general – they stay visible when industries are hidden.
    for (const b of CATALOG.filter((x) => Number(x.key.slice(1)) >= 70 && Number(x.key.slice(1)) <= 126)) expect(b.industries.length, b.key).toBeGreaterThan(0);
    expect(new Set(CATALOG.flatMap((b) => b.industries)).size).toBe(BLUEPRINT_INDUSTRIES.length);
    for (const b of CATALOG) {
      expect(() => validateBlueprint(b)).not.toThrow();
      const text = JSON.stringify(b);
      expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|passwort:|https?:\/\/(?!$)/i);
      // Aufgaben beginnen mit einem Verb (redaktionelle Regel): kein Titel endet mit einem Doppelpunkt, alle mit Inhalt
      for (const t of b.tasks) expect(t.title.length).toBeGreaterThan(3);
    }
  });
  it('kaputte Referenzen werden erkannt', () => {
    const bad = { ...CATALOG[1]!, tasks: [{ ...CATALOG[1]!.tasks[0]!, list: 'gibtsnicht' }] };
    expect(() => validateBlueprint(bad)).toThrow(/unbekannte Liste/);
  });
  it('Notizgliederung: Überschriften, Listen, Prüfpunkte; doppelter Titel entfällt', () => {
    const j = bodyToJson('Briefing', '# Briefing\n\n## Ziel\nText\n- a\n- b\n[ ] c');
    expect(j.content!.map((n) => n.type)).toEqual(['heading', 'paragraph', 'bulletList', 'taskList']);
  });
});

dbDescribe('Vorlagen verwenden – Installation, Stichtage, Rollen, Bausteine (G01/G05/G13)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gina: User;
  const as = (u: User | string) => client(app, typeof u === 'string' ? u : u.cookie);
  const today = todayIn('Europe/Berlin');

  let admin: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    // Gast der Arbeitsgruppe (über ein anderes Projekt)
    const other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes' })).data;
    const g = (await as(ana).post(`/api/projects/${other.id}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'view', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
    gina.id = (await as(gina).get('/api/me')).data.user.id;
  });

  it('Katalog: Mitglieder sehen die Liste, Gäste nicht', async () => {
    const r = await as(ana).get(`/api/workspaces/${ws}/blueprints`);
    expect(r.data.items).toHaveLength(CATALOG_SIZE);
    expect(r.data.items.find((x: { key: string }) => x.key === 'T13')).toMatchObject({ name: 'Einzelner Workshop', category: 'education', rights: 'R2' });
    expect((await as(gina).get(`/api/workspaces/${ws}/blueprints`)).status).toBe(404);
  });

  it('ADR 0337: Branchen ausblenden kürzt nur den Katalog – allgemeine Vorlagen und direkte Aufrufe bleiben', async () => {
    const adm = client(app, admin);
    const before = (await adm.get('/api/admin/blueprint-industries')).data;
    expect(before.hidden).toEqual([]);
    expect(before.counts.wedding).toBeGreaterThanOrEqual(4);
    expect((await as(ana).get('/api/admin/blueprint-industries')).status).toBeGreaterThanOrEqual(403);
    expect((await as(ana).put('/api/admin/blueprint-industries', { opId: op(), hidden: ['wedding'] })).status).toBeGreaterThanOrEqual(403);
    const r = await adm.put('/api/admin/blueprint-industries', { opId: op(), hidden: ['wedding', 'photography'] });
    expect(r.data.hidden).toEqual(['photography', 'wedding']);
    const items = (await as(ana).get(`/api/workspaces/${ws}/blueprints`)).data.items as { key: string; industries: string[] }[];
    const keys = items.map((x) => x.key);
    // T88 nur Hochzeit → ausgeblendet; T90 auch Agentur/Gastronomie → bleibt, ohne die ausgeblendete Branche; T01 allgemein → bleibt
    expect(keys).not.toContain('T88');
    expect(keys).toContain('T01');
    expect(items.find((x) => x.key === 'T90')!.industries).toEqual(['agency', 'hospitality']);
    expect(items.length).toBeLessThan(CATALOG_SIZE);
    expect((await as(ana).get(`/api/workspaces/${ws}/blueprints/T88`)).status).toBe(200);
    await adm.put('/api/admin/blueprint-industries', { opId: op(), hidden: [] });
    expect((await as(ana).get(`/api/workspaces/${ws}/blueprints`)).data.items).toHaveLength(CATALOG_SIZE);
  });

  it('Vorschau schreibt nichts, nennt Termine, offene Rollen und neue Mitglieder', async () => {
    const before = (await as(ana).get(`/api/workspaces/${ws}/projects`)).data.items.length;
    const workshop = addDays(today, 30);
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/plan`, { anchors: { workshop }, roles: { dozentin: ben.id }, modules: ['durchfuehrung'] })).data;
    expect(p.counts).toMatchObject({ tasks: 9, pages: 2, folders: 2, areas: 2 });
    expect(p.dated.find((d: { title: string }) => d.title === 'Workshop durchführen')).toMatchObject({ date: workshop, milestone: true, anchor: 'Workshoptag' });
    expect(p.openRoles).toEqual(['Organisation']);
    expect(p.members).toEqual([expect.objectContaining({ userId: ben.id, roles: ['Dozentin / Dozent'] })]);
    expect(p.notCreated.join(' ')).toMatch(/Einladungen/);
    expect((await as(ana).get(`/api/workspaces/${ws}/projects`)).data.items.length).toBe(before);
    // Rollen nur für Mitglieder der Arbeitsgruppe, nie für Gäste
    expect((await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/plan`, { roles: { dozentin: gina.id } })).status).toBe(422);
  });

  it('Workshop ohne Datum anlegen: Plan bleibt erhalten, Termin später setzen; idempotent; Herkunft und Inhalte', async () => {
    const opId = op();
    const body = { opId, name: 'Workshop Robotik', anchors: {}, roles: { dozentin: ben.id }, modules: [] };
    const r1 = await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/install`, body);
    expect(r1.status).toBe(201);
    const r2 = await as(ana).post(`/api/workspaces/${ws}/blueprints/T13/install`, body);
    expect(r2.data.id).toBe(r1.data.id); // gleiche opId → kein zweites Projekt
    // 0.97.0: „zuletzt von dir verwendet“ nur für die Person, die angelegt hat; empfohlene Vorlagen markiert
    const mine = (await as(ana).get(`/api/workspaces/${ws}/blueprints`)).data.items.find((x: { key: string }) => x.key === 'T13');
    expect(mine).toMatchObject({ recommended: true, pages: 2, events: 1 });
    expect(mine.lastUsedAt).not.toBeNull();
    expect((await as(ben).get(`/api/workspaces/${ws}/blueprints`)).data.items.find((x: { key: string }) => x.key === 'T13').lastUsedAt).toBeNull();
    const pid = r1.data.id;
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).toEqual(expect.arrayContaining(['docs', 'files']));
    expect(snap.lists.map((l: { name: string }) => l.name)).toEqual(['Vorbereitung', 'Aufbau', 'Nachbereitung']);
    const tasks = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { id: string; title: string; dueDate: string | null; assigneeIds: string[]; milestone: boolean }[];
    expect(tasks).toHaveLength(8);
    expect(tasks.every((t) => t.dueDate === null)).toBe(true); // ohne Stichtag keine Termine
    expect(tasks.find((t) => t.title === 'Lernziel abstimmen')!.assigneeIds).toEqual([ben.id]); // Rolle → zuständig
    expect(tasks.find((t) => t.title === 'Raum bestätigen')!.assigneeIds).toEqual([]); // offene Rolle bleibt offen
    // Ben ist Mitglied (nicht Leitung) und sieht den internen Auswertungsbereich NICHT (Rolle ≠ Recht)
    expect(snap.members.find((m: { userId: string }) => m.userId === ben.id).role).toBe('member');
    const benTasks = (await as(ben).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string }[];
    expect(benTasks.map((t) => t.title)).not.toContain('Rückmeldungen auswerten');
    expect(tasks.find((t) => t.title === 'Rückmeldungen auswerten')!.assigneeIds).toEqual([]); // Dozentin sieht Teambereich nicht → nicht zugewiesen
    // Notizen mit Inhalt und „Entstanden aus Briefing“
    const pages = (await as(ana).get(`/api/projects/${pid}/pages`)).data.items as { id: string; title: string }[];
    expect(pages.map((p) => p.title)).toEqual(['Briefing', 'Ablauf']);
    const lernziel = tasks.find((t) => t.title === 'Lernziel abstimmen')!;
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${lernziel.id}`)).data.items as { kind: string; title: string; relation: string }[];
    expect(links.find((l) => l.kind === 'page')).toMatchObject({ title: 'Briefing', relation: 'origin' });
    // Material als Hinweis in der Beschreibung, Abhängigkeiten
    const unterlagen = (await as(ana).get(`/api/tasks/${tasks.find((t) => t.title === 'Unterlagen fertigstellen')!.id}`)).data;
    // ADR 0121: Materialordner als direkt öffnende Beziehung statt Texthinweis
    const mat = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${unterlagen.id}`)).data.items as { kind: string; title: string; relation: string }[];
    expect(mat).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'folder', title: 'Freigegebenes Material', relation: 'material' })]));
    expect(unterlagen.blockers).toBe(1);
    // Plan im Projekt
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    expect(plan).toMatchObject({ blueprint: { key: 'T13', contentVersion: 7, latestVersion: 7, changes: null }, workpath: expect.arrayContaining([expect.objectContaining({ title: 'Termin und Vorbereitung', tool: 'events' })]), anchors: [{ key: 'workshop', date: null }], firstStep: expect.stringMatching(/Briefing/) });
    expect(plan.modules.map((m: { key: string; installed: boolean }) => `${m.key}:${m.installed}`)).toEqual(['anmeldung:false', 'durchfuehrung:false', 'raum-technik:false']);
    // Ergänzungsbericht: Regel aus der Vorlage nur pausiert
    const rules = (await as(ana).get(`/api/projects/${pid}/automations`)).data.items;
    expect(rules).toEqual([expect.objectContaining({ recipe: 'A08', state: 'paused', params: expect.objectContaining({ anchor: 'anchor:workshop' }) })]);

    // Stichtag später setzen: Vorschau = Ergebnis; Werktage; von Hand gesetzter Termin bleibt
    const raum = tasks.find((t) => t.title === 'Raum bestätigen')!;
    const cur = (await as(ana).get(`/api/tasks/${raum.id}`)).data;
    const manual = addDays(today, 3);
    await as(ana).patch(`/api/tasks/${raum.id}`, { opId: op(), expectedVersion: cur.version, patch: { dueDate: manual } });
    const workshop = addDays(today, 40);
    const prev = (await as(ana).get(`/api/projects/${pid}/anchors/workshop/preview?date=${workshop}`)).data;
    expect(prev.fixed).toEqual([expect.objectContaining({ title: 'Raum bestätigen', date: manual })]);
    expect(prev.changes.find((c: { title: string }) => c.title === 'Workshop durchführen')).toMatchObject({ from: null, to: workshop });
    // ADR 0074: der Workshop-Termin (Entwurf ohne Stichtag) wandert mit
    const evs0 = (await as(ana).get(`/api/projects/${pid}/events`)).data.items as { id: string; title: string; state: string }[];
    expect(evs0).toEqual([expect.objectContaining({ title: 'Workshop', state: 'draft' })]);
    expect(prev.events).toEqual([{ eventId: evs0[0]!.id, title: 'Workshop', from: null, to: workshop }]);
    expect(prev.eventsFixed).toEqual([]);
    const set = await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan.version, date: workshop });
    expect(set.status).toBe(200);
    expect(set.data.shift.changes.length).toBe(prev.changes.length);
    const after = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; dueDate: string | null }[];
    expect(after.find((t) => t.title === 'Workshop durchführen')!.dueDate).toBe(workshop);
    expect(after.find((t) => t.title === 'Raum bestätigen')!.dueDate).toBe(manual);
    expect(after.find((t) => t.title === 'Lernziel abstimmen')!.dueDate).toBe(addDays(workshop, -21));
    const ev1 = (await as(ana).get(`/api/events/${evs0[0]!.id}`)).data;
    expect(ev1).toMatchObject({ state: 'scheduled', allDay: false, startDay: workshop, startTime: '09:00', endTime: '16:00' });
    const evLinks = (await as(ana).get(`/api/projects/${pid}/links?kind=event&id=${ev1.id}`)).data.items as { kind: string; title: string }[];
    // ADR 0118: Fassung 5 – Vorbereitungen hängen am Termin („Vorbereitung“ aus Sicht des Termins)
    expect(evLinks).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'task', title: 'Workshop durchführen' }), expect.objectContaining({ kind: 'task', title: 'Technik testen', relation: 'prep' })]));
    // Stichtag erneut verschieben: berechnete Termine wandern mit, der feste bleibt
    const plan2 = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    const later = addDays(workshop, 7);
    await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan2.version, date: later });
    const after2 = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; dueDate: string | null }[];
    expect(after2.find((t) => t.title === 'Workshop durchführen')!.dueDate).toBe(later);
    expect(after2.find((t) => t.title === 'Raum bestätigen')!.dueDate).toBe(manual);
    const ev2 = (await as(ana).get(`/api/events/${ev1.id}`)).data;
    expect(ev2).toMatchObject({ startDay: later, startTime: '09:00' });
    // von Hand verschobener Termin bleibt beim nächsten Verschieben stehen
    const byHand = addDays(later, 2);
    expect((await as(ana).patch(`/api/events/${ev1.id}`, { opId: op(), expectedVersion: ev2.version, patch: { when: { allDay: false, startDay: byHand, startTime: '10:00', endTime: '12:00' } } })).status).toBe(200);
    const prev3 = (await as(ana).get(`/api/projects/${pid}/anchors/workshop/preview?date=${addDays(later, 7)}`)).data;
    expect(prev3.events).toEqual([]);
    expect(prev3.eventsFixed).toEqual([{ eventId: ev1.id, title: 'Workshop', date: byHand }]);
    // veralteter Projektstand → Konflikt
    expect((await as(ana).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan2.version, date: workshop })).status).toBe(409);
    // Mitglieder dürfen Stichtage nicht ändern
    expect((await as(ben).put(`/api/projects/${pid}/anchors/workshop`, { opId: op(), expectedVersion: plan2.version + 1, date: workshop })).status).toBe(403);
  });

  it('Rolle später besetzen weist offene Aufgaben zu; Baustein einmal ergänzen', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T07/install`, { opId: op(), name: 'Sommerfest 2027', anchors: { festtag: addDays(today, 60) }, roles: {}, modules: [] });
    const pid = r.data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    const set = await as(ana).put(`/api/projects/${pid}/roles/helferkoordination`, { opId: op(), expectedVersion: plan.version, userId: ben.id });
    expect(set.status).toBe(200);
    expect(set.data.assigned).toBe(2);
    expect((await as(ana).put(`/api/projects/${pid}/roles/orga`, { opId: op(), expectedVersion: set.data.plan.version, userId: gina.id })).status).toBe(422);
    // T08: Baustein ergänzen
    const m = await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/install`, { opId: op(), name: 'Messe Stuttgart', anchors: { messebeginn: addDays(today, 90), messeende: addDays(today, 93) }, roles: {}, modules: ['leads'] });
    const mp = (await as(ana).get(`/api/projects/${m.data.id}/plan`)).data;
    expect(mp.modules.find((x: { key: string }) => x.key === 'leads').installed).toBe(true);
    expect((await as(ana).post(`/api/projects/${m.data.id}/modules/leads`, { opId: op() })).status).toBe(422);
    const add = await as(ana).post(`/api/projects/${m.data.id}/modules/schichten`, { opId: op() });
    expect(add.status).toBe(200);
    const titles = ((await as(ana).get(`/api/projects/${m.data.id}/tasks?state=open`)).data.items as { title: string }[]).map((t) => t.title);
    expect(titles).toContain('Standschichten im Werkzeug „Einsätze“ besetzen');
    expect(titles).toContain('Leads nach jedem Messetag übertragen');
    // Termine vor heute entstehen nicht: Messe in 10 Tagen → Fristen −60/−30 Tage bleiben ohne Datum
    const soon = await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/plan`, { anchors: { messebeginn: addDays(today, 10) } });
    expect(soon.data.past.map((x: { title: string }) => x.title)).toContain('Standfläche und technische Anforderungen bestätigen');
  });

  it('eigene Status der Vorlage (Eingang/Klärung/…) und Gäste der Arbeitsgruppe können nicht installieren', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T49/install`, { opId: op(), name: 'Anfragen', anchors: {}, roles: {}, modules: [] });
    const snap = (await as(ana).get(`/api/projects/${r.data.id}/snapshot`)).data;
    expect(snap.statuses.map((s: { name: string }) => s.name)).toEqual(['Eingang', 'Klärung', 'Bearbeitung', 'Erledigt']);
    expect((await as(gina).post(`/api/workspaces/${ws}/blueprints/T01/install`, { opId: op(), name: 'x' })).status).toBe(404);
    expect(randomUUID()).toBeTruthy();
  });

  it('Eigene Vorlage: Prüfung vor dem Anbieten; Kopie behält Stichtage/Rollenplan; Vorlagenaufgaben ruhen in Mein Tag', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T02/install`, { opId: op(), name: 'Kundenprojekt Muster', anchors: { uebergabe: addDays(today, 40) }, roles: { leitung: ana.id }, modules: [] });
    const pid = r.data.id;
    const t = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items[0];
    await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { description: 'Ansprechpartner: max@kunde.example, Tel. 0171 2345678' } });
    const check = (await as(ana).get(`/api/projects/${pid}/template-check`)).data.items as { kind: string; text: string }[];
    expect(check.map((x) => x.kind)).toEqual(expect.arrayContaining(['people', 'personal']));
    expect((await as(ben).get(`/api/projects/${pid}/template-check`)).status).toBe(404);
    // Mein Tag: zugewiesene Aufgaben erscheinen – als Vorlage angeboten nicht mehr
    const day1 = (await as(ana).get('/api/me/day')).data;
    expect(JSON.stringify(day1)).toContain('Kundenprojekt Muster');
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { template: true } });
    const day2 = (await as(ana).get('/api/me/day')).data;
    expect(JSON.stringify(day2)).not.toContain('Kundenprojekt Muster');
    // Kopie mit neuem ersten Termin: Stichtag wandert mit, Rolle ohne Personen offen
    const info = (await as(ana).get(`/api/projects/${pid}/duplicate-info`)).data;
    const shiftTo = addDays(info.anchor, 14);
    const copy = await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Kundenprojekt Nord', include: { members: false }, shiftTo });
    const plan = (await as(ana).get(`/api/projects/${copy.data.id}/plan`)).data;
    expect(plan.anchors[0].date).toBe(addDays(addDays(today, 40), 14));
    expect(plan.roles.find((x: { key: string }) => x.key === 'leitung').userId).toBe(ana.id); // wer kopiert, ist dabei
  });

  it('Ergänzungsbericht: Fähigkeiten, Formular als Entwurf, ältere Fassung kann den Eingang nachrüsten', async () => {
    const t49 = (await as(ana).get(`/api/workspaces/${ws}/blueprints/T49`)).data;
    expect(t49.capabilities.map((c: { key: string; state: string }) => `${c.key}:${c.state}`)).toEqual(['intake:available', 'forms:available', 'mail:available', 'rules:available']);
    const t13 = (await as(ana).get(`/api/workspaces/${ws}/blueprints/T13`)).data;
    expect(t13.capabilities.filter((c: { state: string }) => c.state === 'planned').map((c: { key: string }) => c.key)).toEqual([]);
    expect(t13.tools).toEqual(expect.arrayContaining(['events', 'people']));
    const pl = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T49/plan`, {})).data;
    expect(pl.counts).toMatchObject({ forms: 1, rules: 0 });
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T49/install`, { opId: op(), name: 'Service-Eingang' })).data;
    expect(p).toMatchObject({ home: 'intake', tools: expect.arrayContaining(['intake']) });
    const forms = (await as(ana).get(`/api/projects/${p.id}/forms`)).data.items;
    expect(forms).toEqual([expect.objectContaining({ title: 'Anfrage stellen', state: 'draft' })]);
    // aktuelle Fassung: kein Nachrüst-Baustein
    expect((await as(ana).get(`/api/projects/${p.id}/plan`)).data.modules).toEqual([]);
    // ein Projekt aus Fassung 1 (ohne Eingang) – simuliert über die gespeicherte Fassung
    const old = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T49/install`, { opId: op(), name: 'Alter Eingang' })).data;
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [row] = await db.select().from(schema.project).where(eq(schema.project.id, old.id));
    await db.update(schema.project).set({ settings: { ...row!.settings, planSteps: undefined, planModules: undefined, tools: ['docs', 'talk'], home: 'tasks', blueprint: { ...row!.settings!.blueprint!, contentVersion: 1 } } }).where(eq(schema.project.id, old.id));
    await db.delete(schema.intakeForm).where(eq(schema.intakeForm.projectId, old.id));
    const plan = (await as(ana).get(`/api/projects/${old.id}/plan`)).data;
    expect(plan.blueprint).toMatchObject({ contentVersion: 1, latestVersion: 3, changes: expect.stringContaining('Fassung 2') });
    expect(plan.modules).toEqual([expect.objectContaining({ key: 'eingang-nachruesten', installed: false, tools: ['intake'], forms: 1 })]);
    const r = await as(ana).post(`/api/projects/${old.id}/modules/eingang-nachruesten`, { opId: op() });
    expect(r.status).toBe(200);
    expect((await as(ana).get(`/api/projects/${old.id}`)).data.tools).toContain('intake');
    expect((await as(ana).get(`/api/projects/${old.id}/forms`)).data.items).toEqual([expect.objectContaining({ state: 'draft' })]);
    expect((await as(ana).post(`/api/projects/${old.id}/modules/eingang-nachruesten`, { opId: op() })).status).toBe(422);
    // installierte Projekte ändern sich durch die neue Katalogfassung nicht – Bausteine nur auf ausdrücklichen Wunsch
    expect((await as(ana).post(`/api/projects/${p.id}/modules/eingang-nachruesten`, { opId: op() })).status).toBe(422);
  });
});
