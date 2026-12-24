import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { converter, sheetNames, toPdf } from '../src/platform/office.js';

const fixture = (name: string) => readFileSync(new URL(`../../../tests/e2e/fixtures/${name}`, import.meta.url));
const hasOffice = !!converter();

/**
 * ADR 0130 (check 0.111 U06): Office preview – DOCX/XLSX/PPTX as PDF per version, sheet name, clear reasons for
 * the broken/encrypted; the original remains downloadable.
 */
describe('Office conversion', () => {
  it('Sheet names from XLSX; encrypted/broken is named', async () => {
    expect(sheetNames(fixture('budget.xlsx'), 'xlsx')).toEqual(['Kosten', 'Personal']);
    if (!hasOffice) return;
    expect(await toPdf(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]), 'docx')).toEqual({ ok: false, reason: 'encrypted' });
    expect(await toPdf(Buffer.from('kein zip'), 'docx')).toEqual({ ok: false, reason: 'damaged' });
  });
  it.skipIf(!hasOffice)('DOCX (two pages), PPTX (three slides) as PDF', async () => {
    const d = await toPdf(fixture('ablauf.docx'), 'docx');
    expect(d).toMatchObject({ ok: true, pages: 2 });
    const p = await toPdf(fixture('praesentation.pptx'), 'pptx');
    expect(p).toMatchObject({ ok: true, pages: 3 });
  }, 120_000);
});

dbDescribe('Office preview of files', () => {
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

  it('Upload triggers the preview; status per version; no Office file → none', async () => {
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
    // Original remains unchanged downloadable
    const orig = await app.request(`/api/files/${doc.id}/download`, { headers: { cookie: ana.cookie } });
    expect(Buffer.from(await orig.arrayBuffer()).equals(fixture('ablauf.docx'))).toBe(true);
    const txt = (await upload('Notiz.txt', new TextEncoder().encode('Hallo'))).file;
    expect((await client(app, ana.cookie).get(`/api/files/${txt.id}/preview`)).data.state).toBe('none');
  }, 120_000);

  it.skipIf(!hasOffice)('Broken file: clear reason, re-try possible; tables with sheet names', async () => {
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

  it('Office attachment: Preview without filing file, original remains and deletion also locks the cache', async () => {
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
