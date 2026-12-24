import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * W2 (ADR 0073): Verlauf im Vorgang und Datei-Uploads in öffentlichen Formularen – erlaubte Arten mit Prüfung des
 * Dateianfangs, Größe, Zugehörigkeit zur Einreichung, Wiederholung ohne Doppel, Aufräumen nicht abgeschickter Dateien.
 */
dbDescribe('Eingang: Verlauf und Uploads (W2)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let token: string;
  let formId: string;
  const as = (u: User) => client(app, u.cookie);
  const pub = () => client(app);
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF\n');
  const up = (sid: string, name: string, body: Buffer | string, tok = token) =>
    Promise.resolve(
      app.request(`/api/f/${tok}/files?submission=${sid}`, { method: 'POST', headers: { origin: 'http://localhost:3999', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' }, body: typeof body === 'string' ? body : new Uint8Array(body) }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anmeldungen' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
    formId = randomUUID();
    const f = await as(ana).post(`/api/projects/${pid}/forms`, {
      opId: op(),
      id: formId,
      title: 'Bewerbung',
      intro: '',
      confirm: 'Danke!',
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
        { key: 'cv', label: 'Lebenslauf', kind: 'file', required: true },
      ],
    });
    expect(f.status).toBe(201);
    token = f.data.token;
    expect((await up(randomUUID(), 'a.pdf', PDF)).status).toBe(410); // Entwurf nimmt nichts an
    await as(ana).patch(`/api/forms/${formId}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
  });

  it('Upload: erlaubte Art mit passendem Inhalt; falsche Endung, getarnter Inhalt, leere Datei abgelehnt', async () => {
    const sid = randomUUID();
    const ok = await up(sid, 'Lebenslauf.pdf', PDF);
    expect(ok.status).toBe(201);
    expect(ok.data).toMatchObject({ name: 'Lebenslauf.pdf', size: PDF.length });
    expect((await up(sid, 'tool.exe', Buffer.from('MZ\x90\x00'))).status).toBe(422);
    expect((await up(sid, 'bild.png', PDF)).data.message).toMatch(/passt nicht/); // Endung ≠ Inhalt
    expect((await up(sid, 'leer.pdf', Buffer.alloc(0))).status).toBe(422);
    expect((await up(sid, 'notiz.txt', Buffer.from([0x41, 0x00, 0x42]))).status).toBe(422);
    expect((await up(sid, '../../etc/passwd.txt', 'Hallo')).data.name).toBe('.._.._etc_passwd.txt');
    expect((await up('kaputt', 'a.pdf', PDF)).status).toBe(400);
  });

  it('Absenden: Datei wird Anhang des Vorgangs; fremde oder fehlende Datei abgelehnt; Wiederholung ohne Doppel', async () => {
    const sid = randomUUID();
    const a = (await up(sid, 'Lebenslauf.pdf', PDF)).data.id;
    // ohne Datei / mit Datei einer anderen Einreichung
    expect((await pub().post(`/api/f/${token}`, { submissionId: sid, answers: { name: 'Lea' } })).data.fieldErrors).toHaveProperty('cv');
    const other = (await up(randomUUID(), 'x.pdf', PDF)).data.id;
    expect((await pub().post(`/api/f/${token}`, { submissionId: sid, answers: { name: 'Lea', cv: other } })).status).toBe(422);
    const s1 = await pub().post(`/api/f/${token}`, { submissionId: sid, answers: { name: 'Lea', cv: a } });
    expect(s1.status).toBe(201);
    const s2 = await pub().post(`/api/f/${token}`, { submissionId: sid, answers: { name: 'Lea', cv: a } });
    expect(s2.data.receipt).toBe(s1.data.receipt);
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items;
    expect(items).toHaveLength(1);
    const d = (await as(ana).get(`/api/intake/${items[0].id}`)).data;
    expect(d.messages[0].body).toContain('Lebenslauf: Lebenslauf.pdf');
    expect(d.messages[0].attachments).toEqual([expect.objectContaining({ name: 'Lebenslauf.pdf', size: PDF.length, mime: 'application/pdf' })]);
    const dl = await app.request(`/api/intake-attachments/${d.messages[0].attachments[0].id}`, { headers: { cookie: ana.cookie } });
    expect(dl.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await dl.arrayBuffer()).equals(PDF)).toBe(true);
    // Formular ohne Datei-Feld nimmt nichts an
    const f2 = await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'Kontakt', intro: '', confirm: '', fields: [{ key: 'n', label: 'Name', kind: 'text', required: true }] });
    await as(ana).patch(`/api/forms/${f2.data.id}`, { opId: op(), expectedVersion: f2.data.version, patch: { state: 'open' } });
    expect((await up(randomUUID(), 'a.pdf', PDF, f2.data.token)).status).toBe(422);
  });

  it('Verlauf im Vorgang: Eingang, Zuständigkeit, Zustand, Zuordnung – ohne Titel fremder Inhalte', async () => {
    const item = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items[0];
    let v = item.version;
    v = (await as(ana).patch(`/api/intake/${item.id}`, { opId: op(), expectedVersion: v, patch: { assigneeId: ben.id } })).data.version;
    v = (await as(ana).patch(`/api/intake/${item.id}`, { opId: op(), expectedVersion: v, patch: { state: 'clarify' } })).data.version;
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Geheime Bewertung' })).data;
    await as(ana).put(`/api/intake/${item.id}/relations`, { opId: op(), to: { kind: 'task', id: task.id }, on: true });
    const d = (await as(ben).get(`/api/intake/${item.id}`)).data;
    expect(d.history.map((h: { kind: string }) => h.kind)).toEqual(['received', 'assigned', 'state', 'related']);
    expect(d.history[0]).toMatchObject({ source: 'form', actorId: null });
    expect(d.history[1]).toMatchObject({ assigneeId: ben.id, actorId: ana.id });
    expect(d.history[2]).toMatchObject({ from: 'new', to: 'clarify' });
    expect(d.history[3]).toMatchObject({ toKind: 'task' });
    expect(JSON.stringify(d.history)).not.toContain('Geheime Bewertung');
  });

  it('nicht abgeschickte Uploads verfallen nach 24 Stunden samt Datei', async () => {
    const id = (await up(randomUUID(), 'liegen.pdf', PDF)).data.id;
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    await db.update(schema.intakeUpload).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(schema.intakeUpload.id, id));
    const { purgeUploads } = await import('../src/modules/intake/uploads.js');
    expect(await purgeUploads()).toBe(1);
    const rows = await db.select().from(schema.intakeUpload);
    expect(rows.some((u) => u.id === id)).toBe(false);
    expect(rows.some((u) => u.usedAt)).toBe(true); // verwendete bleiben (Anhang des Vorgangs)
    expect(await purgeUploads()).toBe(0); // jüngere unverwendete bleiben bis 24 h
  });
});
