import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; version: number; fields: Record<string, unknown> };

/**
 * Paket P18 „Eigene Felder“: Felder je Projekt (Text, Zahl, Datum, Auswahl, Person, Ja/Nein), Werte als Delta,
 * Tabelle sortiert und filtert danach, Löschen räumt auf, Gäste, Duplizieren.
 */
dbDescribe('Eigene Felder', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cara: User;
  let gina: User;
  let pid: string;
  const F: Record<string, { id: string; version: number }> = {};
  const T: Record<string, Task> = {};
  const as = (u: User) => client(app, u.cookie);
  const set = (u: User, task: string, values: Record<string, unknown>) => as(u).patch(`/api/tasks/${task}/fields`, { opId: op(), set: values });
  const table = async (qs: string) => ((await as(ana).get(`/api/projects/${pid}/table?state=all&${qs}`)).data.items as Task[]).map((x) => x.title);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    for (const title of ['Stand', 'Flyer', 'Catering', 'Technik']) T[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@extern.test', access: 'edit', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina Gast', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gina = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Felder anlegen: alle Arten, im Snapshot in Reihenfolge; Name eindeutig; Gäste verwalten nicht', async () => {
    const mk = async (name: string, kind: string, options: unknown[] = []) => {
      const r = await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name, kind, options });
      expect(r.status).toBe(201);
      F[name] = r.data;
    };
    expect((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.fields).toEqual([]);
    await mk('Kosten', 'number');
    await mk('Phase', 'select', [
      { id: 'plan', name: 'Planung', color: 'blue' },
      { id: 'bau', name: 'Aufbau', color: 'amber' },
      { id: 'ab', name: 'Abbau', color: 'gray' },
    ]);
    await mk('Ansprechperson', 'person');
    await mk('Lieferung', 'date');
    await mk('Notiz', 'text');
    await mk('Bestellt', 'checkbox');
    const snap = (await as(ben).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.fields.map((f: { name: string; kind: string }) => `${f.name}:${f.kind}`)).toEqual(['Kosten:number', 'Phase:select', 'Ansprechperson:person', 'Lieferung:date', 'Notiz:text', 'Bestellt:checkbox']);
    expect(snap.fields[0].options).toEqual([]);
    expect((await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'kosten', kind: 'text' })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'X', kind: 'formel' })).status).toBe(400);
    expect((await as(gina).post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Gast', kind: 'text' })).status).toBe(403);
    expect((await as(gina).get(`/api/projects/${pid}/snapshot`)).data.fields).toHaveLength(6);
    expect((await as(cara).get(`/api/projects/${pid}/fields`)).status).toBe(404);
  });

  it('Werte setzen: je Art geprüft, als Delta, leeren mit null, Verlauf nennt das Feld', async () => {
    let r = await set(ana, T.Stand!.id, { [F.Kosten!.id]: 1200.5, [F.Phase!.id]: 'bau', [F.Ansprechperson!.id]: ben.id, [F.Lieferung!.id]: '2026-11-03', [F.Notiz!.id]: '  Strom 16A  ', [F.Bestellt!.id]: true });
    expect(r.status).toBe(200);
    expect(r.data.fields).toEqual({ [F.Kosten!.id]: 1200.5, [F.Phase!.id]: 'bau', [F.Ansprechperson!.id]: ben.id, [F.Lieferung!.id]: '2026-11-03', [F.Notiz!.id]: 'Strom 16A', [F.Bestellt!.id]: true });
    expect(r.data.version).toBe(T.Stand!.version + 1);
    // Delta: eine zweite Person ändert ein anderes Feld, nichts geht verloren
    r = await set(ben, T.Stand!.id, { [F.Kosten!.id]: 1500 });
    expect(r.data.fields[F.Phase!.id]).toBe('bau');
    expect(r.data.fields[F.Kosten!.id]).toBe(1500);
    // Leeren: null, leerer Text, „Nein“
    r = await set(ana, T.Stand!.id, { [F.Notiz!.id]: '   ', [F.Bestellt!.id]: false, [F.Lieferung!.id]: null });
    expect(Object.keys(r.data.fields).sort()).toEqual([F.Kosten!.id, F.Phase!.id, F.Ansprechperson!.id].sort());
    // Ungültig
    expect((await set(ana, T.Flyer!.id, { [F.Phase!.id]: 'gibtsnicht' })).status).toBe(422);
    expect((await set(ana, T.Flyer!.id, { [F.Kosten!.id]: 'viel' })).status).toBe(422);
    expect((await set(ana, T.Flyer!.id, { [F.Lieferung!.id]: '2026-02-30' })).status).toBe(422);
    expect((await set(ana, T.Flyer!.id, { [F.Ansprechperson!.id]: cara.id })).status).toBe(422);
    expect((await set(ana, T.Flyer!.id, { [F.Bestellt!.id]: 'ja' })).status).toBe(422);
    expect((await set(ana, T.Flyer!.id, { '00000000-0000-4000-8000-000000000000': 'x' })).status).toBe(422);
    const act = (await as(ana).get(`/api/projects/${pid}/activity?task=${T.Stand!.id}`)).data.items;
    expect(act.some((a: { meta: { fields?: string[] } }) => a.meta?.fields?.includes('custom:Phase'))).toBe(true);
    // Gast mit „Bearbeiten“ darf Werte setzen
    expect((await set(gina, T.Flyer!.id, { [F.Phase!.id]: 'plan' })).status).toBe(200);
  });

  it('Tabelle: nach Feld sortieren (leere zuletzt) und filtern', async () => {
    await set(ana, T.Flyer!.id, { [F.Kosten!.id]: 80, [F.Lieferung!.id]: '2026-10-30', [F.Bestellt!.id]: true });
    await set(ana, T.Catering!.id, { [F.Kosten!.id]: 900, [F.Phase!.id]: 'ab', [F.Ansprechperson!.id]: ana.id });
    expect(await table(`sort=f:${F.Kosten!.id}`)).toEqual(['Flyer', 'Catering', 'Stand', 'Technik']);
    expect(await table(`sort=f:${F.Kosten!.id}&dir=desc`)).toEqual(['Stand', 'Catering', 'Flyer', 'Technik']);
    // Auswahl: in der Reihenfolge der Werte (Planung, Aufbau, Abbau)
    expect(await table(`sort=f:${F.Phase!.id}`)).toEqual(['Flyer', 'Stand', 'Catering', 'Technik']);
    // Person: nach Name (Ana vor Ben)
    expect((await table(`sort=f:${F.Ansprechperson!.id}`)).slice(0, 2)).toEqual(['Catering', 'Stand']);
    expect(await table(`field=${F.Phase!.id}:bau`)).toEqual(['Stand']);
    expect(await table(`field=${F.Phase!.id}:none`)).toEqual(['Technik']);
    expect(await table(`field=${F.Bestellt!.id}:true`)).toEqual(['Flyer']);
    expect(await table(`field=${F.Ansprechperson!.id}:${ben.id}`)).toEqual(['Stand']);
    expect((await as(ana).get(`/api/projects/${pid}/table?sort=f:kaputt`)).status).toBe(400);
  });

  it('Feld pflegen: umbenennen, umsortieren, Auswahlwert entfernen räumt Aufgaben auf', async () => {
    const phase = (await as(ana).get(`/api/projects/${pid}/fields`)).data.items.find((f: { id: string }) => f.id === F.Phase!.id);
    const r = await as(ana).patch(`/api/fields/${F.Phase!.id}`, {
      opId: op(),
      expectedVersion: phase.version,
      patch: { name: 'Projektphase', options: phase.options.filter((o: { id: string }) => o.id !== 'ab'), afterId: null },
    });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ name: 'Projektphase', version: phase.version + 1 });
    const fields = (await as(ana).get(`/api/projects/${pid}/fields`)).data.items;
    expect(fields[0].name).toBe('Projektphase');
    const cat = (await as(ana).get(`/api/tasks/${T.Catering!.id}`)).data;
    expect(cat.fields[F.Phase!.id]).toBeUndefined();
    expect(cat.fields[F.Kosten!.id]).toBe(900);
    expect((await as(ana).patch(`/api/fields/${F.Phase!.id}`, { opId: op(), expectedVersion: phase.version, patch: { name: 'X' } })).status).toBe(409);
    expect((await as(ana).patch(`/api/fields/${F.Kosten!.id}`, { opId: op(), expectedVersion: 1, patch: { options: [] } })).status).toBe(422);
  });

  it('Duplizieren: Felder kommen mit, Werte zeigen auf die neuen Felder; Personen nur, wenn sie mitkommen', async () => {
    const n = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Messe 2027' })).data.id;
    const snap = (await as(ana).get(`/api/projects/${n}/snapshot`)).data;
    expect(snap.fields.map((f: { name: string }) => f.name)).toEqual(['Projektphase', 'Kosten', 'Ansprechperson', 'Lieferung', 'Notiz', 'Bestellt']);
    const ids = new Map(snap.fields.map((f: { name: string; id: string }) => [f.name, f.id]));
    const stand = ((await as(ana).get(`/api/projects/${n}/table?q=Stand`)).data.items as Task[])[0]!;
    expect(stand.fields).toEqual({ [ids.get('Kosten') as string]: 1500, [ids.get('Projektphase') as string]: 'bau' });
    const m = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Messe mit Team', include: { members: true } })).data.id;
    const ids2 = new Map((await as(ana).get(`/api/projects/${m}/snapshot`)).data.fields.map((f: { name: string; id: string }) => [f.name, f.id]));
    const stand2 = ((await as(ana).get(`/api/projects/${m}/table?q=Stand`)).data.items as Task[])[0]!;
    expect(stand2.fields[ids2.get('Ansprechperson') as string]).toBe(ben.id);
  });

  it('Feld löschen: Werte verschwinden aus allen Aufgaben, Aufgaben bleiben', async () => {
    expect((await as(gina).del(`/api/fields/${F.Kosten!.id}`, { opId: op() })).status).toBe(403);
    expect((await as(ana).del(`/api/fields/${F.Kosten!.id}`, { opId: op() })).status).toBe(200);
    const items = (await as(ana).get(`/api/projects/${pid}/table?state=all`)).data.items as Task[];
    expect(items).toHaveLength(4);
    expect(items.some((x) => F.Kosten!.id in x.fields)).toBe(false);
    expect((await set(ana, T.Stand!.id, { [F.Kosten!.id]: 1 })).status).toBe(422);
    expect((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.fields).toHaveLength(5);
  });
});
