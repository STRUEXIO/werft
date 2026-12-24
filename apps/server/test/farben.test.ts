import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0134 (Briefing Paket C): eigene Farben an jeder zuweisbaren Stelle. Fachlicher Farbwert = Palettenname oder
 * normalisiertes #RRGGBB; Label, Feldoption, Aufgabenakzent und Bereich behalten ihn beim Duplizieren (Vorlagen) und
 * im Export; Palettenfarben bleiben unverändert; ungültige Werte werden abgelehnt und nicht gespeichert.
 */
dbDescribe('Eigene Farben', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const snap = async (p: string) => (await as(ana).get(`/api/projects/${p}/snapshot`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Farben' })).data.id;
  });

  it('Label: eigene Farbe normalisiert, Palette bleibt, Ungültiges abgelehnt', async () => {
    const own = await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Eigen', color: '#146b62' });
    expect(own.status).toBe(201);
    expect(own.data.color).toBe('#146B62');
    const pal = await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Palette', color: 'teal' });
    expect(pal.data.color).toBe('teal');
    for (const bad of ['#14b6', 'javascript:alert(1)', 'var(--x)', '#GGGGGG', 'Teal'])
      expect((await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: `x${bad.length}`, color: bad })).status).toBe(400);
    const up = await as(ana).patch(`/api/labels/${pal.data.id}`, { opId: op(), expectedVersion: pal.data.version, patch: { color: 'FFF9C4' } });
    expect(up.status).toBe(200);
    expect(up.data.color).toBe('#FFF9C4');
    const labels = (await snap(pid)).labels as { name: string; color: string }[];
    expect(labels.map((l) => [l.name, l.color])).toEqual([
      ['Eigen', '#146B62'],
      ['Palette', '#FFF9C4'],
    ]);
  });

  it('Feldoption, Akzent und Bereich mit eigener Farbe; Duplizieren (Vorlage) behält alle Farbwerte', async () => {
    const f = await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Phase', kind: 'select', options: [{ id: 'a', name: 'Aufbau', color: '#146b62' }, { id: 'b', name: 'Abbau', color: 'amber' }] });
    expect(f.status).toBe(201);
    expect(f.data.options.map((o: { color: string }) => o.color)).toEqual(['#146B62', 'amber']);
    expect((await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Kaputt', kind: 'select', options: [{ id: 'x', name: 'X', color: 'url(x)' }] })).status).toBe(400);
    const t0 = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand' })).data;
    const t1 = await as(ana).patch(`/api/tasks/${t0.id}`, { opId: op(), expectedVersion: t0.version, patch: { accent: '#000000' } });
    expect(t1.data.accent).toBe('#000000');
    const area = await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Technik', color: '#146B62' });
    expect(area.status).toBeLessThan(300);

    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Farben 2027' })).data.id as string;
    const s = await snap(copy);
    expect((s.labels as { color: string }[]).map((l) => l.color)).toEqual(['#146B62', '#FFF9C4']);
    expect((s.fields as { options: { color: string }[] }[])[0]!.options.map((o) => o.color)).toEqual(['#146B62', 'amber']);
    const areas = (await as(ana).get(`/api/projects/${copy}/areas`)).data;
    expect(JSON.stringify(areas)).toContain('#146B62');
    const task = ((await as(ana).get(`/api/projects/${copy}/tasks?state=open`)).data.items as { title: string; accent: string | null }[]).find((x) => x.title === 'Stand');
    expect(task?.accent).toBe('#000000');
  });

  it('Export enthält die Farbwerte unverändert', async () => {
    const r = await as(ana).get(`/api/projects/${pid}/export.json`);
    expect(r.status).toBe(200);
    const text = JSON.stringify(r.data);
    expect(text).toContain('#146B62');
    expect(text).toContain('#FFF9C4');
  });
});
