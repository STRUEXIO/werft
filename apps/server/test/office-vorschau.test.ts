import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { converter, sheetNames, toPdf } from '../src/platform/office.js';

const fixture = (name: string) => readFileSync(new URL(`../../../tests/e2e/fixtures/${name}`, import.meta.url));
const hasOffice = !!converter();

/**
 * ADR 0130 (Nachprüfung 0.111 U06): Office-Vorschau – DOCX/XLSX/PPTX als PDF je Fassung, Blattnamen, klare Gründe für
 * Kaputtes/Verschlüsseltes; das Original bleibt herunterladbar. Ohne LibreOffice (Build-Stufe) nur die Grenzfälle.
 */
describe('Office-Umwandlung', () => {
  it('Blattnamen aus XLSX; verschlüsselt/kaputt wird benannt', async () => {
    expect(sheetNames(fixture('budget.xlsx'), 'xlsx')).toEqual(['Kosten', 'Personal']);
    if (!hasOffice) return;
    expect(await toPdf(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]), 'docx')).toEqual({ ok: false, reason: 'encrypted' });
    expect(await toPdf(Buffer.from('kein zip'), 'docx')).toEqual({ ok: false, reason: 'damaged' });
  });
  it.skipIf(!hasOffice)('DOCX (zwei Seiten), PPTX (drei Folien) als PDF', async () => {
    const d = await toPdf(fixture('ablauf.docx'), 'docx');
    expect(d).toMatchObject({ ok: true, pages: 2 });
    const p = await toPdf(fixture('praesentation.pptx'), 'pptx');
    expect(p).toMatchObject({ ok: true, pages: 3 });
  }, 120_000);
});

dbDescribe('Office-Vorschau an Dateien', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const upload = (name: string, body: Uint8Array) =>
    Promise.resolve(app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' }, body: new Blob([new Uint8Array(body)]) })).then(async (r) => (await r.json()) as { file: { id: string } });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string, ws: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await client(app, ana.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data;
    pid = p.id;
    await client(app, ana.cookie).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
  });

  it('Hochladen stößt die Vorschau an; Stand je Fassung; keine Office-Datei → none', async () => {
    const { idle } = await import('../src/modules/files/preview.js');
    const doc = (await upload('Ablauf.docx', fixture('ablauf.docx'))).file;
    const first = (await client(app, ana.cookie).get(`/api/files/${doc.id}/preview`)).data;
    expect(['pending', 'ready', 'failed']).toContain(first.state);
    await idle();
    const st = (await client(app, ana.cookie).get(`/api/files/${doc.id}/preview`)).data;
    if (hasOffice) {
      expect(st).toMatchObject({ state: 'ready', pages: 2 });
      const pdf = await app.request(`/api/files/${doc.id}/preview.pdf`, { headers: { cookie: ana.cookie } });
      expect(pdf.headers.get('content-disposition')).toMatch(/attachment/);
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    } else expect(st).toMatchObject({ state: 'failed', reason: 'unavailable' });
    // Original bleibt unverändert herunterladbar
    const orig = await app.request(`/api/files/${doc.id}/download`, { headers: { cookie: ana.cookie } });
    expect(Buffer.from(await orig.arrayBuffer()).equals(fixture('ablauf.docx'))).toBe(true);
    const txt = (await upload('Notiz.txt', new TextEncoder().encode('Hallo'))).file;
    expect((await client(app, ana.cookie).get(`/api/files/${txt.id}/preview`)).data.state).toBe('none');
  }, 120_000);

  it.skipIf(!hasOffice)('Kaputte Datei: klarer Grund, erneuter Versuch möglich; Tabellen mit Blattnamen', async () => {
    const { idle } = await import('../src/modules/files/preview.js');
    const bad = (await upload('Kaputt.docx', fixture('kaputt.docx'))).file;
    const xls = (await upload('Budget.xlsx', fixture('budget.xlsx'))).file;
    await idle();
    expect((await client(app, ana.cookie).get(`/api/files/${bad.id}/preview`)).data).toMatchObject({ state: 'failed', reason: 'damaged' });
    const x = (await client(app, ana.cookie).get(`/api/files/${xls.id}/preview`)).data;
    expect(x).toMatchObject({ state: 'ready', sheets: ['Kosten', 'Personal'] });
    expect((await client(app, ana.cookie).post(`/api/files/${bad.id}/preview/retry`, {})).data.state).toBe('pending');
    await idle();
  }, 120_000);

  it('Office-Anhang: Vorschau ohne Ablage-Datei, Original bleibt erhalten und Löschen sperrt auch den Cache', async () => {
    const c = client(app, ana.cookie);
    const task = (await c.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Unterlage prüfen' })).data;
    const body = fixture('ablauf.docx');
    const response = await app.request(`/api/tasks/${task.id}/attachments?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream', 'x-file-name': 'Ablauf.docx', 'x-werft-upload': '1' }, body: new Blob([new Uint8Array(body)]) });
    expect(response.status).toBe(201);
    const a = await response.json();
    const { idle } = await import('../src/modules/attachments/preview.js');
    expect(['pending', 'ready', 'failed']).toContain((await c.get(`/api/attachments/${a.id}/preview`)).data.state);
    await idle();
    const state = (await c.get(`/api/attachments/${a.id}/preview`)).data;
    if (hasOffice) {
      expect(state).toMatchObject({ state: 'ready', pages: 2 });
      const pdf = await app.request(`/api/attachments/${a.id}/preview.pdf`, { headers: { cookie: ana.cookie } });
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.headers.get('content-disposition')).toMatch(/^attachment;/);
    } else expect(state).toMatchObject({ state: 'failed', reason: 'unavailable' });
    const original = await app.request(`/api/attachments/${a.id}`, { headers: { cookie: ana.cookie } });
    expect(Buffer.from(await original.arrayBuffer())).toEqual(body);
    await c.del(`/api/attachments/${a.id}`, { opId: op() });
    expect((await c.get(`/api/attachments/${a.id}/preview`)).status).toBe(404);
    expect((await c.get(`/api/attachments/${a.id}/preview.pdf`)).status).toBe(404);
  }, 120_000);
});
