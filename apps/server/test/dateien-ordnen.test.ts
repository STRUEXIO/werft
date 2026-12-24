import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { fileTypeGroup } from '@werft/contracts';
import { db, schema } from '../src/platform/db/index.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type F = { id: string; name: string; path?: string[]; versionAt: string; versionNumber: number };

/**
 * 0.149 (ADR 0151): Ablage sortieren, suchen, eingrenzen – natürliche Namen, drei Datumsbedeutungen, stabile
 * Gleichstände, Filter vor dem Seitenschnitt, Projektsuche mit Pfad, Sichtbarkeit nach Bereichen.
 */
dbDescribe('Dateien ordnen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let pläne: string;
  let technik: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = async (u: User, name: string, mime: string, folder?: string, same = '') => {
    const r = await app.request(`/api/projects/${pid}/files?opId=${op()}${folder ? `&folder=${folder}` : ''}${same}`, {
      method: 'POST',
      headers: {
        cookie: u.cookie,
        origin: 'http://localhost:3999',
        'content-type': mime,
        'x-file-name': encodeURIComponent(name),
        'x-werft-upload': '1',
      },
      body: `${name} ${randomUUID()}`,
    });
    const data = await r.json();
    expect(r.status).toBeLessThan(300);
    return data.file as F;
  };
  const query = async (u: User, qs: string) => {
    const r = await as(u).get(`/api/projects/${pid}/files/query?${qs}`);
    expect(r.status).toBe(200);
    return r.data as {
      files: F[];
      total: number;
      typeCounts: Record<string, number>;
      uploaders: { id: string; n: number }[];
    };
  };
  const names = async (u: User, qs: string) => (await query(u, qs)).files.map((f) => f.name);
  const stamp = (id: string, set: Partial<{ createdAt: Date; updatedAt: Date }>) => db.update(schema.file).set(set).where(eq(schema.file.id, id));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Festival' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, {
      opId: op(),
      expectedVersion: p.version,
      patch: { tools: ['files', 'approvals'] },
    });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Technik' })).data;
    technik = area.id;
    await as(ana).patch(`/api/areas/${area.id}`, {
      opId: op(),
      expectedVersion: area.version,
      patch: { visibility: 'team' },
    });
    pläne = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Pläne' })).data.id;
  });

  it('Typgruppen: eine Tabelle für Oberfläche und Server', () => {
    expect(fileTypeGroup('image/png', 'a.png')).toBe('image');
    expect(fileTypeGroup('application/octet-stream', 'Folien.pptx')).toBe('slides');
    expect(fileTypeGroup('application/pdf', 'x')).toBe('pdf');
    expect(fileTypeGroup('text/plain', 'liste.txt')).toBe('document');
    expect(fileTypeGroup('application/x-foo', 'x.bin')).toBe('other');
  });

  it('Name natürlich, beide Richtungen; Gleichstand stabil über Name und ID', async () => {
    const a = await upload(ana, 'Datei 10.txt', 'text/plain');
    const b = await upload(ana, 'Datei 2.txt', 'text/plain');
    const c = await upload(ana, 'datei 1.txt', 'text/plain');
    expect(await names(ana, 'sort=name')).toEqual(['datei 1.txt', 'Datei 2.txt', 'Datei 10.txt']);
    expect(await names(ana, 'sort=name&dir=desc')).toEqual(['Datei 10.txt', 'Datei 2.txt', 'datei 1.txt']);
    // bisherige Ordneransicht nutzt dieselbe Reihenfolge
    expect(((await as(ana).get(`/api/projects/${pid}/files`)).data.files as F[]).map((f) => f.name)).toEqual(['datei 1.txt', 'Datei 2.txt', 'Datei 10.txt']);
    // identische Zeitstempel: Name entscheidet, in beiden Richtungen gleich
    const same = new Date('2026-05-01T10:00:00Z');
    for (const f of [a, b, c]) await stamp(f.id, { updatedAt: same });
    expect(await names(ana, 'sort=updated')).toEqual(['datei 1.txt', 'Datei 2.txt', 'Datei 10.txt']);
    expect(await names(ana, 'sort=updated&dir=desc')).toEqual(['datei 1.txt', 'Datei 2.txt', 'Datei 10.txt']);
    await stamp(b.id, { updatedAt: new Date('2026-05-02T10:00:00Z') });
    expect((await names(ana, 'sort=updated&dir=desc'))[0]).toBe('Datei 2.txt');
    // Seiten nach dem Sortieren
    expect(await names(ana, 'sort=name&limit=2&offset=2')).toEqual(['Datei 10.txt']);
    expect((await query(ana, 'sort=name&limit=2')).total).toBe(3);
  });

  it('Drei Datumsbedeutungen: geändert, erstmals hochgeladen, aktuelle Fassung – auch nach Wiederherstellung', async () => {
    const plan = await upload(ana, 'Bühnenplan.pdf', 'application/pdf', pläne);
    const v2 = await upload(ana, 'Bühnenplan.pdf', 'application/pdf', pläne, '&same=version'); // gleicher Name im Ordner → neue Fassung
    expect(v2.id).toBe(plan.id);
    const versions = (await as(ana).get(`/api/files/${plan.id}/versions`)).data.items as {
      id: string;
      number: number;
    }[];
    const v1 = versions.find((x) => x.number === 1)!;
    await db
      .update(schema.fileVersion)
      .set({ createdAt: new Date('2026-01-10T08:00:00Z') })
      .where(eq(schema.fileVersion.id, v1.id));
    await db
      .update(schema.fileVersion)
      .set({ createdAt: new Date('2026-03-10T08:00:00Z') })
      .where(sql`${schema.fileVersion.fileId} = ${plan.id} and ${schema.fileVersion.number} = 2`);
    await stamp(plan.id, { createdAt: new Date('2026-01-10T08:00:00Z') });
    expect((await as(ana).post(`/api/files/${plan.id}/versions/${v1.id}/restore`, { opId: op() })).status).toBe(200);
    const [f] = (await query(ana, `folder=${pläne}`)).files;
    expect(f!.versionNumber).toBe(1);
    expect(f!.versionAt).toBe('2026-01-10T08:00:00.000Z'); // Uploaddatum der wiederhergestellten Fassung
    const other = await upload(ben, 'Lageplan.pdf', 'application/pdf', pläne);
    await db
      .update(schema.fileVersion)
      .set({ createdAt: new Date('2026-02-01T08:00:00Z') })
      .where(eq(schema.fileVersion.fileId, other.id));
    await stamp(other.id, { createdAt: new Date('2026-02-01T08:00:00Z'), updatedAt: new Date('2026-02-01T08:00:00Z') });
    // geändert: Wiederherstellung ist eine Änderung → Bühnenplan zuletzt; Fassung: Lageplan jünger
    expect(await names(ana, `folder=${pläne}&sort=updated&dir=desc`)).toEqual(['Bühnenplan.pdf', 'Lageplan.pdf']);
    expect(await names(ana, `folder=${pläne}&sort=version&dir=desc`)).toEqual(['Lageplan.pdf', 'Bühnenplan.pdf']);
    expect(await names(ana, `folder=${pläne}&sort=created`)).toEqual(['Bühnenplan.pdf', 'Lageplan.pdf']);
    // Zeitraum mit Datumsbezug und Zeitzone (Tagesgrenze Berlin)
    expect(await names(ana, `folder=${pläne}&dateBy=version&from=2026-01-01&to=2026-01-31&tz=Europe/Berlin`)).toEqual(['Bühnenplan.pdf']);
    expect(await names(ana, `folder=${pläne}&dateBy=created&from=2026-02-01&to=2026-02-01&tz=Europe/Berlin`)).toEqual(['Lageplan.pdf']);
    await stamp(other.id, { createdAt: new Date('2026-01-31T23:30:00Z') }); // in Berlin schon der 1. Februar
    expect(await names(ana, `folder=${pläne}&dateBy=created&from=2026-02-01&to=2026-02-01&tz=Europe/Berlin`)).toEqual(['Lageplan.pdf']);
    expect(await names(ana, `folder=${pläne}&dateBy=created&from=2026-02-01&to=2026-02-01&tz=UTC`)).toEqual([]);
  });

  it('Projektsuche mit Pfad; Suchmuster ohne Platzhalter-Missbrauch', async () => {
    const sub = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Alt', parentId: pläne })).data.id;
    await upload(ana, 'Bühnenplan_alt 100%.pdf', 'application/pdf', sub);
    const r = await query(ana, 'scope=project&q=bühnen');
    expect(r.files.map((f) => [f.name, f.path])).toEqual([
      // ICU: Satzzeichen „_“ vor „.“
      ['Bühnenplan_alt 100%.pdf', ['Pläne', 'Alt']],
      ['Bühnenplan.pdf', ['Pläne']],
    ]);
    expect(await names(ana, 'scope=project&q=100%25')).toEqual(['Bühnenplan_alt 100%.pdf']);
    expect(await names(ana, 'scope=project&q=_')).toEqual(['Bühnenplan_alt 100%.pdf']);
    // Ordneransicht trägt keinen Pfad
    expect((await query(ana, `folder=${pläne}`)).files[0]!.path).toBeUndefined();
  });

  it('Filter: Typ mit Zählern, Uploader der aktuellen Fassung, offene Rückmeldungen, Abnahme, für mich neu', async () => {
    const img = await upload(ben, 'Foto 1.png', 'image/png');
    const deck = await upload(ana, 'Pitch.pptx', 'application/octet-stream');
    const all = await query(ana, 'scope=project&type=image');
    expect(all.files.map((f) => f.name)).toEqual(['Foto 1.png']);
    expect(all.typeCounts).toMatchObject({ image: 1, pdf: 3, document: 3, slides: 1 });
    expect(await names(ana, 'scope=project&type=slides,image')).toEqual(['Foto 1.png', 'Pitch.pptx']);
    expect(await names(ana, `scope=project&uploader=${ben.id}`)).toEqual(['Foto 1.png', 'Lageplan.pdf']);
    expect((await query(ana, `scope=project&uploader=${ben.id}`)).uploaders.find((u) => u.id === ana.id)?.n).toBeGreaterThan(0);
    // offene Rückmeldung
    await as(ana).post(`/api/files/${img.id}/comments`, { opId: op(), id: randomUUID(), body: 'Unscharf' });
    expect(await names(ana, 'scope=project&open=1')).toEqual(['Foto 1.png']);
    // Abnahme
    expect(
      (
        await as(ana).post(`/api/projects/${pid}/approvals`, {
          opId: op(),
          id: randomUUID(),
          kind: 'file',
          targetId: deck.id,
          approverId: ben.id,
        })
      ).status,
    ).toBeLessThan(300);
    expect(await names(ana, 'scope=project&approval=pending')).toEqual(['Pitch.pptx']);
    expect(await names(ana, 'scope=project&approval=none&type=slides')).toEqual([]);
    // für mich neu: Bens Foto (fremde Fassung, nie geöffnet); Anas eigene Dateien nicht
    expect(await names(ana, 'scope=project&new=1')).toContain('Foto 1.png');
    expect(await names(ana, 'scope=project&new=1')).not.toContain('Pitch.pptx');
    // ungültige Abfrage
    expect((await as(ana).get(`/api/projects/${pid}/files/query?sort=boese`)).status).toBe(400);
    expect((await as(ana).get(`/api/projects/${pid}/files/query?type=image,drop%20table`)).status).toBe(400);
  });

  it('Sichtbarkeit: Bereichsordner bleiben verborgen, auch über Suche, Zähler und Adresse', async () => {
    const geheim = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Technik intern', areaId: technik })).data.id;
    await upload(ana, 'Bühnenplan geheim.pdf', 'application/pdf', geheim);
    expect(await names(ana, 'scope=project&q=geheim')).toEqual(['Bühnenplan geheim.pdf']);
    expect(await names(ben, 'scope=project&q=geheim')).toEqual([]);
    expect((await query(ben, 'scope=project&type=pdf')).typeCounts.pdf).toBe(3);
    expect((await as(ben).get(`/api/projects/${pid}/files/query?folder=${geheim}`)).status).toBe(404);
  });
});
