import { beforeAll, expect, it } from 'vitest';
import { xlsx } from '../src/platform/xlsx.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0348: provider directory of a workspace – members read/write, experiences with average, projects see a short form */
dbDescribe('Dienstleisterverzeichnis', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string;
  let ana: { cookie: string; id: string }, ben: { cookie: string; id: string }, gast: { cookie: string; id: string };
  const as = (u: { cookie: string }) => client(app, u.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    ana = await inviteNewUser(app, s.cookie, ws, 'planung@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'kollege@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Hochzeit Klein' })).data;
    pid = p.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'paar@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Paar', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
  });

  let id: string;
  it('anlegen, ändern, Erfahrungen mit Durchschnitt', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/providers`, { opId: op(), name: 'Gourmet Catering Müller', trade: 'Catering', contactName: 'Eva Müller', email: 'Eva@Mueller.test', phone: '06271 123', contractUntil: '2027-12-31', contractNote: 'Rahmenvertrag 5 % Rabatt' });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.email).toBe('eva@mueller.test');
    id = r.data.id;
    const u = await as(ben).patch(`/api/workspaces/${ws}/providers/${id}`, { opId: op(), expectedVersion: r.data.version, patch: { notes: 'Vegane Menüs sehr gut' } });
    expect(u.status).toBe(200);
    await as(ana).post(`/api/workspaces/${ws}/providers/${id}/experiences`, { opId: op(), rating: 5, text: 'Pünktlich, top', projectId: pid });
    const e = await as(ben).post(`/api/workspaces/${ws}/providers/${id}/experiences`, { opId: op(), rating: 4, text: 'Etwas teuer' });
    expect(e.data.rating).toBe(4.5);
    expect(e.data.experiences[0]).toMatchObject({ rating: 4, projectName: null });
    expect(e.data.experiences[1]).toMatchObject({ rating: 5, projectName: 'Hochzeit Klein' });
    // ben is no member of the project
    expect((await as(ben).post(`/api/workspaces/${ws}/providers/${id}/experiences`, { opId: op(), rating: 3, projectId: pid })).status).toBe(422);
  });

  it('Projekt sieht Kurzform; Gäste nie; Löschen nur Admin oder Anlegende', async () => {
    const items = (await as(ana).get(`/api/projects/${pid}/providers`)).data.items;
    expect(items[0]).toMatchObject({ name: 'Gourmet Catering Müller', trade: 'Catering', rating: 4.5 });
    expect(items[0].notes).toBeUndefined();
    expect((await as(gast).get(`/api/projects/${pid}/providers`)).status).toBe(403);
    expect((await as(gast).get(`/api/workspaces/${ws}/providers`)).status).toBe(404);
    expect((await as(ben).post(`/api/workspaces/${ws}/providers/${id}/remove`, { opId: op() })).status).toBe(403);
    expect((await as(ana).post(`/api/workspaces/${ws}/providers/${id}/remove`, { opId: op() })).status).toBe(200);
  });

  const upload = (u: { cookie: string }, name: string, body: string | Uint8Array) =>
    app.request(`/api/workspaces/${ws}/providers/import?opId=${op()}`, { method: 'POST', headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream' }, body: (typeof body === 'string' ? new TextEncoder().encode(body) : body) as unknown as BodyInit });

  it('Logo: nur kleine Bilder, als Bild abrufbar, entfernbar', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const r = await as(ana).post(`/api/workspaces/${ws}/providers`, { opId: op(), name: 'Licht & Ton GmbH', logo: png });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.logoUrl).toMatch(/\/logo\?v=/);
    const img = await app.request(r.data.logoUrl, { headers: { cookie: ben.cookie } });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect((await app.request(r.data.logoUrl, { headers: { cookie: gast.cookie } })).status).toBe(404);
    const bad = await as(ana).patch(`/api/workspaces/${ws}/providers/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { logo: 'data:image/png;base64,AAAA' } });
    expect(bad.status).toBe(422);
    const off = await as(ana).patch(`/api/workspaces/${ws}/providers/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { logo: null } });
    expect(off.data.logoUrl).toBeNull();
  });

  it('Import: CSV mit eigenen Überschriften, Doppelte übersprungen', async () => {
    const csv = '\ufeffFirma;Gewerk;Ansprechpartner;E-Mail;Telefon;Vertrag bis;Farbe\r\nDJ Sonic;DJ;Tom;tom@sonic.test;0171 1;31.12.2027;blau\r\nLicht & Ton GmbH;Technik;;;;;\r\nZeltverleih Kraus;Verleih;;keine-mail;;;\r\n';
    const r = await upload(ana, 'liste.csv', csv);
    const d = (await r.json()) as { imported: number; skipped: string[]; warnings: string[]; items: { name: string; contractUntil: string | null; email: string }[] };
    expect(r.status, JSON.stringify(d)).toBe(200);
    expect(d.imported).toBe(2);
    expect(d.skipped).toEqual(['Licht & Ton GmbH']);
    expect(d.items.find((x) => x.name === 'DJ Sonic')).toMatchObject({ contractUntil: '2027-12-31', email: 'tom@sonic.test' });
    expect(d.warnings.join(' ')).toMatch(/Farbe/);
    expect(d.warnings.join(' ')).toMatch(/keine-mail/);
  });

  it('Import: Excel und vCard; Gäste nie', async () => {
    const book = xlsx([{ name: 'Liste', rows: [['Dienstleister', 'Branche', 'Website'], ['Floristik Rose', 'Blumen', 'rose.test']], header: true }]);
    const x = await upload(ben, 'liste.xlsx', book);
    expect(((await x.json()) as { imported: number }).imported).toBe(1);
    const vcf = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Lena Koch\r\nORG:Konditorei Süß;Filiale\r\nTITLE:Torten\r\nEMAIL;TYPE=work:lena@suess.test\r\nTEL;TYPE=cell:0160 9\r\nADR;TYPE=work:;;Hauptstr. 1;Eberbach;;69412;DE\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Fotograf Max\r\nEND:VCARD\r\n';
    const v = await upload(ana, 'kontakte.vcf', vcf);
    const d = (await v.json()) as { imported: number; items: { name: string; contactName: string; trade: string; address: string }[] };
    expect(d.imported).toBe(2);
    expect(d.items[0]).toMatchObject({ name: 'Konditorei Süß', contactName: 'Lena Koch', trade: 'Torten', address: 'Hauptstr. 1, Eberbach, 69412, DE' });
    expect((await upload(gast, 'x.csv', 'Name\r\nA\r\n')).status).toBe(404);
    const none = await upload(ana, 'x.csv', 'Spalte;Andere\r\nA;B\r\n');
    expect(((await none.json()) as { warnings: string[]; imported: number }).warnings[0]).toMatch(/Namen/);
  });

  it('Zugang in Projekten: verbundener Kontakt mit Gastzugang oder Einladung – nur für die Leitung sichtbar', async () => {
    const prov = (await as(ana).post(`/api/workspaces/${ws}/providers`, { opId: op(), name: 'Partyservice Sonne', email: 'info@sonne.test' })).data;
    const c = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: crypto.randomUUID(), name: 'Sonne Küche', email: 'kueche@sonne.test', providerId: prov.id })).data.contact;
    expect(c.provider?.id).toBe(prov.id);
    expect((await as(ana).get(`/api/workspaces/${ws}/providers/${prov.id}/access`)).data.items).toEqual([]);
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kueche@sonne.test', access: 'comment', wholeProject: true, onlyAssigned: true, until: '2027-07-01' });
    expect(inv.status, JSON.stringify(inv.data)).toBe(201);
    const items = (await as(ana).get(`/api/workspaces/${ws}/providers/${prov.id}/access`)).data.items;
    expect(items).toEqual([{ projectId: pid, projectName: 'Hochzeit Klein', contactName: 'Sonne Küche', state: 'invited', access: 'comment', until: '2027-07-01' }]);
    // ben is a workspace member but not lead of the project → sees nothing
    expect((await as(ben).get(`/api/workspaces/${ws}/providers/${prov.id}/access`)).data.items).toEqual([]);
  });
});
