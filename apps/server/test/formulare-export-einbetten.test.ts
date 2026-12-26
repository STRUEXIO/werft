import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * 0.297.0 (ADR 0304): export of submissions (lead only, audited, formulas neutralised, shortened items left out),
 * embedding origins (validated, only effective for open forms), receipt answers removed on retention.
 */
dbDescribe('Forms: export and embedding', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let pid: string;
  let ws: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const pub = () => client(app);
  const fields = [
    { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
    { key: 'teil', label: 'Teil', kind: 'section', required: false, page: true },
    { key: 'tage', label: 'Tage', kind: 'multi', required: false, options: ['Fr', 'Sa'] },
    { key: 'anzahl', label: 'Anzahl', kind: 'number', required: false },
    { key: 'ok', label: 'Einverstanden', kind: 'consent', required: true },
  ];
  async function openForm(title: string, extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    const f = await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id, title, fields, ...extra });
    expect(f.status).toBe(201);
    const o = await as(ana).patch(`/api/forms/${id}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    return o.data as { id: string; token: string; version: number; embedOrigins: string[] };
  }

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    ana = await inviteNewUser(app, s.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anmeldungen' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id, role: 'member' });
  });

  it('export: one column per field without sections, formulas neutralised, lead only, audited', async () => {
    const f = await openForm('Helfer');
    const send = (answers: Record<string, unknown>) => pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers });
    expect((await send({ name: '=HYPERLINK("x")', tage: ['Sa', 'Fr'], anzahl: '2,5', ok: true })).status).toBe(201);
    expect((await send({ name: 'Lea', ok: true })).status).toBe(201);
    const r = await app.request(`/api/forms/${f.id}/export.csv`, { headers: { cookie: ana.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toMatch(/attachment; filename="helfer-\d{4}-\d{2}-\d{2}\.csv"/);
    const text = await r.text();
    const lines = text.replace(/^﻿/, '').split('\r\n');
    expect(lines[0]).toBe('"Quittung";"Eingegangen";"Zustand";"Name";"Tage";"Anzahl";"Einverstanden"');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")";"Fr; Sa";"2,5";"ja"`);
    expect(lines[1]).toContain('"Neu"');
    expect(lines[2]).toContain('"Lea";"";"";"ja"');
    // members (also with "edit") do not manage forms
    expect((await app.request(`/api/forms/${f.id}/export.csv`, { headers: { cookie: ben.cookie } })).status).toBe(403);
    expect((await app.request(`/api/forms/${randomUUID()}/export.csv`, { headers: { cookie: ana.cookie } })).status).toBe(404);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const logged = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'export.form'));
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0]!.detail)).not.toContain('Lea');
    // 0.310: the same as Excel – numbers as numbers, text never as a formula, header with filter, second sheet
    const x = await app.request(`/api/forms/${f.id}/export.xlsx`, { headers: { cookie: ana.cookie } });
    expect(x.status).toBe(200);
    expect(x.headers.get('content-type')).toContain('spreadsheetml');
    expect(x.headers.get('content-disposition')).toMatch(/helfer-\d{4}-\d{2}-\d{2}\.xlsx/);
    const { unzipSync, strFromU8 } = await import('fflate');
    const zip = unzipSync(new Uint8Array(await x.arrayBuffer()));
    const sheet = strFromU8(zip['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('<t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t>');
    expect(sheet).not.toContain('<f>');
    expect(sheet).toMatch(/<c r="F2" s="0"><v>2\.5<\/v><\/c>/);
    expect(sheet).toContain('<autoFilter ref="A1:G3"/>');
    expect(strFromU8(zip['xl/workbook.xml']!)).toContain('name="Exportstand"');
    expect((await app.request(`/api/forms/${f.id}/export.xlsx`, { headers: { cookie: ben.cookie } })).status).toBe(403);
    expect((await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'export.form'))).map((l) => (l.detail as { format: string }).format).sort()).toEqual(['csv', 'xlsx']);
  });

  it('retention removes the original answers from the receipt; export leaves shortened items out', async () => {
    const f = await openForm('Kurzzeit');
    expect((await pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers: { name: 'Geheim', ok: true } })).status).toBe(201);
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { id: string; formId: string; version: number }[];
    const it0 = items.find((i) => i.formId === f.id)!;
    expect((await as(ana).patch(`/api/intake/${it0.id}`, { opId: op(), expectedVersion: it0.version, patch: { state: 'closed' } })).status).toBe(200);
    expect((await as(ana).put(`/api/projects/${pid}/intake/retention`, { opId: op(), days: 30 })).status).toBe(200);
    const { purgeIntake } = await import('../src/modules/intake/service.js');
    expect((await purgeIntake(new Date(Date.now() + 31 * 86_400_000))).redacted).toBeGreaterThanOrEqual(1);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const receipts = await db.select({ payload: schema.intakeReceipt.payload }).from(schema.intakeReceipt).where(eq(schema.intakeReceipt.itemId, it0.id));
    expect(receipts.length).toBeGreaterThan(0);
    expect(receipts.every((x) => x.payload === null)).toBe(true);
    const csv = await (await app.request(`/api/forms/${f.id}/export.csv`, { headers: { cookie: ana.cookie } })).text();
    expect(csv).not.toContain('Geheim');
    expect(csv.replace(/^﻿/, '').split('\r\n')).toHaveLength(1);
  });

  it('embedding: only https origins without path; effective only while the form is open', async () => {
    const bad = async (o: string) => (await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'x', fields, embedOrigins: [o] })).status;
    expect(await bad('http://www.beispiel.de')).toBe(400);
    expect(await bad('https://www.beispiel.de/seite')).toBe(400);
    expect(await bad('https://*.beispiel.de')).toBe(400);
    expect(await bad("https://a.de 'unsafe-inline'")).toBe(400);
    const f = await openForm('Eingebettet', { embedOrigins: ['https://www.Beispiel.de', 'https://verein.example:8443'] });
    expect(f.embedOrigins).toEqual(['https://www.beispiel.de', 'https://verein.example:8443']);
    const { embedOriginsOf } = await import('../src/modules/intake/forms.js');
    expect(await embedOriginsOf(f.token)).toEqual(['https://www.beispiel.de', 'https://verein.example:8443']);
    expect(await embedOriginsOf('kein-token')).toEqual([]);
    const paused = await as(ana).patch(`/api/forms/${f.id}`, { opId: op(), expectedVersion: f.version, patch: { state: 'paused' } });
    expect(paused.status).toBe(200);
    expect(await embedOriginsOf(f.token)).toEqual([]);
  });
});
