import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, expect, it } from 'vitest';
import { config } from '../src/app/config.js';
import { db } from '../src/platform/db/index.js';
import { effectiveTrashDays } from '../src/platform/limits.js';
import { purgeTrash } from '../src/modules/files/service.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
const DAY = 86_400_000;

/**
 * 0.156.1 – Nachprüfung 0.156.0, Paket 1 „Schutzregeln“:
 * R156-01 verborgene Tags weder über Konfliktantwort noch Zuweisung oder Transfer nutzbar;
 * R156-02 zugesagte Schonfrist überlebt weitere Änderungen (30 → 10 → 20, 30 → 10 → 5, andere Felder, Zurücksetzen).
 */
dbDescribe('Korrektur 0.156.1: Tag-Rechte und Schonfrist', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied
  let gast: User; // Gast mit „Bearbeiten“
  let pid: string;
  let dst: string;
  let intern: string;
  let sichtbar: string;
  let hiddenTag: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = async (name: string, folder?: string, p = pid) => {
    const r = await app.request(`/api/projects/${p}/files?opId=${op()}${folder ? `&folder=${folder}` : ''}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
      body: `${name} ${randomUUID()}`,
    });
    expect(r.status).toBeLessThan(300);
    return ((await r.json()) as { file: { id: string } }).file.id;
  };
  const tags = async (u: User, p = pid) => ((await as(u).get(`/api/projects/${p}/file-tags`)).data.items as { id: string; name: string }[]).map((x) => x.name);
  const mk = (u: User, name: string, p = pid) => as(u).post(`/api/projects/${p}/file-tags`, { opId: op(), id: randomUUID(), name, color: null });
  const set = (u: User, fileIds: string[], add: string[], remove: string[] = []) => as(u).post(`/api/projects/${pid}/files/tags`, { opId: op(), fileIds, add, remove });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const project = async (name: string) => {
      const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data;
      const full = (await as(ana).get(`/api/projects/${p.id}`)).data;
      await as(ana).patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: full.version, patch: { tools: ['files'] } });
      return p.id as string;
    };
    pid = await project('Messe');
    dst = await project('Messe 2027');
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    await as(ana).post(`/api/projects/${dst}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'partner@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Pia Partner', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Vertrag' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Intern', areaId: area.id })).data.id;
    const geheim = await upload('intern.txt', intern);
    sichtbar = await upload('sichtbar.txt');
    // Leitung: Tag anlegen, nicht gepflegt, nur an der verborgenen Datei
    const t = (await mk(ana, 'Interne Prüfung')).data;
    await as(ana).patch(`/api/projects/${pid}/file-tags/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { curated: false } });
    await set(ana, [geheim], [t.id]);
    hiddenTag = t.id;
  });

  it('R156-01: Konflikt liefert keinen verborgenen Datensatz; Zuweisung mit fremder ID abgelehnt (Mitglied und Gast)', async () => {
    expect(await tags(ben)).not.toContain('Interne Prüfung');
    const c = await mk(ben, 'interne prüfung');
    expect(c.status).toBe(422);
    expect(JSON.stringify(c.data)).not.toContain(hiddenTag);
    expect(c.data.tag).toBeUndefined();
    // Zuweisung mit erratener/bekannter ID: wie „gibt es nicht mehr“, nichts geändert
    const r = await set(ben, [sichtbar], [hiddenTag]);
    expect(r.status).toBe(422);
    expect(await tags(ben)).not.toContain('Interne Prüfung');
    expect((await set(gast, [sichtbar], [hiddenTag])).status).toBe(422);
    // Gäste legen weiterhin keine Tags an
    expect((await mk(gast, 'Neu vom Gast')).status).toBe(403);
    // gemischte Sammelauswahl: auch zusammen mit einem sichtbaren Tag abgelehnt (alles oder nichts)
    const presse = (await mk(ben, 'Presse')).data.id;
    expect((await set(ben, [sichtbar], [presse, hiddenTag])).status).toBe(422);
    expect((await set(ben, [sichtbar], [presse])).data.changed).toBe(1);
  });

  it('R156-01: Sichtbares bleibt nutzbar – gepflegt, eigen, an sichtbaren Dateien; Leitung sieht alles; Konflikt bei sichtbarem nennt ihn', async () => {
    const own = await mk(ben, 'Eigen');
    expect((await set(ben, [sichtbar], [own.data.id])).data.changed).toBe(1);
    const dup = await mk(ben, 'eigen');
    expect(dup.status).toBe(422);
    expect(dup.data.tag.id).toBe(own.data.id);
    const g = (await mk(ana, 'Gepflegt')).data;
    expect(g.curated).toBe(true);
    expect((await set(gast, [sichtbar], [g.id])).data.changed).toBe(1);
    expect(await tags(ana)).toContain('Interne Prüfung');
  });

  it('R156-01: Rechteentzug – ein Tag, der nur noch an Verborgenem hängt, ist nicht mehr zuweisbar', async () => {
    const t = (await mk(ana, 'Kurzzeitig')).data;
    await as(ana).patch(`/api/projects/${pid}/file-tags/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { curated: false } });
    const f = await upload('wandert.txt');
    await set(ana, [f], [t.id]);
    expect(await tags(ben)).toContain('Kurzzeitig');
    // Datei wandert in den Teambereich → für Ben verborgen
    await as(ana).post(`/api/projects/${pid}/files/move`, { opId: op(), fileIds: [f], folderId: intern, allowWider: true });
    expect(await tags(ben)).not.toContain('Kurzzeitig');
    expect((await set(ben, [sichtbar], [t.id])).status).toBe(422);
  });

  it('R156-01: Transfer ordnet keinen im Ziel verborgenen Tag zu', async () => {
    // Ziel: Ana legt dort einen ungepflegten Tag an einer Datei in einem Teambereich an
    const area = (await as(ana).post(`/api/projects/${dst}/areas`, { opId: op(), name: 'Geheim' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const fo = (await as(ana).post(`/api/projects/${dst}/folders`, { opId: op(), name: 'Geheim', areaId: area.id })).data.id;
    const df = await upload('ziel-intern.txt', fo, dst);
    const zt = (await mk(ana, 'Presse', dst)).data;
    await as(ana).patch(`/api/projects/${dst}/file-tags/${zt.id}`, { opId: op(), expectedVersion: zt.version, patch: { curated: false } });
    await as(ana).post(`/api/projects/${dst}/files/tags`, { opId: op(), fileIds: [df], add: [zt.id], remove: [] });
    expect(await tags(ben, dst)).not.toContain('Presse');
    // Ben verschiebt „sichtbar.txt“ (Tag „Presse“) ins Ziel
    const preview = (await as(ben).post(`/api/projects/${pid}/files/transfer`, { opId: op(), fileIds: [sichtbar], targetProjectId: dst, dryRun: true })).data;
    expect(preview.tags.mapped).not.toContain('Presse');
    expect(preview.tags.notCarried).toContain('Presse');
  });

  it('R156-02: 30 → 10 → 20 und 30 → 10 → 5 behalten die Schonfrist; andere Felder und Zurücksetzen auch', async () => {
    const storage = async () => (await client(app, admin).get('/api/admin/storage')).data;
    const limits = async (l: Record<string, unknown>) => client(app, admin).put('/api/admin/limits', { opId: op(), expectedVersion: (await storage()).version, limits: l });
    const base = config.trashDays; // 30
    const now = Date.now();
    expect((await limits({ trashDays: 10 })).data.retention).toMatchObject({ effectiveDays: base, protectedDays: base });
    // 10 → 20: verlängert den Zielwert, verkürzt aber die wirksamen 30 → Zusage bleibt
    const r20 = (await limits({ trashDays: 20 })).data.retention;
    expect(r20).toMatchObject({ effectiveDays: base, instanceDays: 20, protectedDays: base });
    expect(effectiveTrashDays(now + 9 * DAY)).toBe(base);
    expect(effectiveTrashDays(now + 19 * DAY)).toBe(base); // zweite Zusage (bis jetzt + 20) läuft noch
    expect(effectiveTrashDays(now + 21 * DAY)).toBe(20);
    // → 5: keine Zusage endet vorzeitig
    await limits({ trashDays: 5 });
    expect(effectiveTrashDays(now + 19 * DAY)).toBe(base);
    expect(effectiveTrashDays(now + 21 * DAY)).toBe(5);
    // nur das Uploadlimit ändern, unverändert speichern, Neustart (neu laden) – nichts geht verloren
    await limits({ maxUploadMb: 10 });
    await limits({});
    const { loadRuntimeSettings } = await import('../src/modules/administration/runtime.js');
    await loadRuntimeSettings();
    expect((await storage()).retention).toMatchObject({ effectiveDays: base, protectedDays: base });
    // zurücksetzen auf die Servervorgabe: wirksam bleibt die Zusage
    await limits({ trashDays: null, maxUploadMb: null });
    expect((await storage()).retention.effectiveDays).toBe(base);
    expect(effectiveTrashDays(now + 21 * DAY)).toBe(base);
  });

  it('R156-02: gealterte Datei im Papierkorb bleibt bis zum zugesagten Zeitpunkt, danach wird bereinigt', async () => {
    const f = await upload('alt.txt');
    expect((await as(ana).post(`/api/projects/${pid}/files/trash-many`, { opId: op(), fileIds: [f] })).data.changed).toBe(1);
    await db.execute(sql`update file set deleted_at = now() - interval '25 days' where id = ${f}::uuid`);
    // wirksam sind (Zusage) 30 Tage – 25 Tage alt bleibt
    await purgeTrash(effectiveTrashDays());
    expect((await db.execute(sql`select count(*)::int as n from file where id = ${f}::uuid`))[0]).toMatchObject({ n: 1 });
    // nach Ablauf aller Zusagen gilt der Zielwert (30 = Servervorgabe): 31 Tage alt → bereinigt
    await db.execute(sql`update file set deleted_at = now() - interval '31 days' where id = ${f}::uuid`);
    await purgeTrash(effectiveTrashDays(Date.now() + 40 * DAY));
    expect((await db.execute(sql`select count(*)::int as n from file where id = ${f}::uuid`))[0]).toMatchObject({ n: 0 });
  });
});
