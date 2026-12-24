import { beforeAll, expect, it } from 'vitest';
import * as Y from 'yjs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { JSONContent } from '@tiptap/core';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0137/0138 (Briefing Paket E, Stufe 4–5): Wiki-Paket als ZIP (lesbares Markdown mit relativen Links und Bildern,
 * verlustfreier Inhalt, Manifest) – nur Sichtbares. Import mit Vorschau, ohne unbemerkte Duplikate; Markdown, HTML und
 * Word einzeln; unsichere Pfade und aktive Inhalte fallen weg.
 */
dbDescribe('Wiki-Paket', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let other: string;
  let hb: string;
  let an: string;
  let geh: string;
  const as = (u: User) => client(app, u.cookie);
  const page = async (title: string, extra: Record<string, unknown> = {}, p = pid) => (await as(ana).post(`/api/projects/${p}/pages`, { opId: op(), title, ...extra })).data.id as string;
  async function write(pageId: string, content: JSONContent[]) {
    const rt = await import('../src/modules/docs/richtext.js');
    const service = await import('../src/modules/docs/service.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [c] = await db.select({ docId: schema.docContent.docId }).from(schema.docContent).where(eq(schema.docContent.pageId, pageId));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, rt.jsonToState({ type: 'doc', content }));
    expect(await service.persistContent({ pageId, projectId: pid, workspaceId: ws }, c!.docId, doc, [ana.id])).toBe('ok');
  }
  const get = async (u: User, url: string) => {
    const r = await app.request(url, { headers: { cookie: u.cookie } });
    return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type') };
  };
  const upload = async (u: User, p: string, name: string, body: Uint8Array, qs: string) => {
    const r = await app.request(`/api/projects/${p}/pages/import?${qs}`, {
      method: 'POST',
      headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream', 'x-werft-upload': '1', 'x-file-name': encodeURIComponent(name) },
      body: body as BodyInit,
    });
    return { status: r.status, data: await r.json() };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Teamwiki' })).data.id;
    other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Neues Wiki' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${other}/guests`, { opId: op(), email: 'gast@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gast', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Personal' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    hb = await page('Handbuch', { noteDate: '2026-11-05', tags: ['Team'] });
    an = await page('Anreise', { parentId: hb });
    geh = await page('Gehälter', { areaId: a.id });
    // Bild an der Startseite
    const png = new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(32)]));
    const img = await app.request(`/api/pages/${hb}/assets?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'image/png', 'x-werft-upload': '1' }, body: png as BodyInit });
    const src = ((await img.json()) as { src: string }).src;
    await write(hb, [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Willkommen' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }, { type: 'werftPageLink', attrs: { pageId: an } }, { type: 'text', text: ' und ' }, { type: 'werftPageLink', attrs: { pageId: geh } }] },
      { type: 'image', attrs: { src, alt: 'Lageplan' } },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Schlüssel abholen' }] }] }] },
    ]);
    await write(an, [{ type: 'paragraph', content: [{ type: 'text', text: 'Zurück zum ' }, { type: 'werftPageLink', attrs: { pageId: hb } }] }]);
    await write(geh, [{ type: 'paragraph', content: [{ type: 'text', text: 'Vertraulich 4711' }] }]);
  });

  it('Export-Vorschau und Paket: nur Sichtbares, relative Links, Bilder, verlustfreier Inhalt, Manifest', async () => {
    expect((await as(ben).get(`/api/projects/${pid}/pages/package/preview`)).data).toMatchObject({ pages: 2, images: 1 });
    expect((await as(ana).get(`/api/projects/${pid}/pages/package/preview`)).data).toMatchObject({ pages: 3, images: 1 });
    const r = await get(ana, `/api/projects/${pid}/pages/package?root=${hb}`);
    expect(r.type).toBe('application/zip');
    const z = unzipSync(r.bytes);
    const m = JSON.parse(strFromU8(z['werft-wiki.json']!));
    expect(m.format).toBe('werft-wiki');
    expect(m.pages.map((p: { title: string }) => p.title)).toEqual(['Handbuch', 'Anreise']);
    const md = strFromU8(z['seiten/Handbuch.md']!);
    expect(md).toContain('[Anreise](Handbuch/Anreise.md)');
    expect(md).toContain('[Gehälter](/p/');
    expect(md).toMatch(/!\[Lageplan\]\(\.\.\/bilder\/[0-9a-f-]{36}\.png\)/);
    expect(strFromU8(z['seiten/Handbuch/Anreise.md']!)).toContain('[Handbuch](../Handbuch.md)');
    expect(Object.keys(z).some((k) => k.startsWith('bilder/'))).toBe(true);
    expect(JSON.parse(strFromU8(z['seiten/Handbuch.werft.json']!)).content[1].content[1]).toEqual({ type: 'werftPageLink', attrs: { pageId: an } });
    // Ben: ganzes Wiki ohne den vertraulichen Bereich
    const b = unzipSync((await get(ben, `/api/projects/${pid}/pages/package`)).bytes);
    const all = Object.entries(b).map(([k, v]) => k + strFromU8(v as Uint8Array)).join('\n');
    expect(all).not.toContain('Vertraulich 4711');
    expect(all).not.toContain('Gehälter');
    expect(strFromU8(b['seiten/Handbuch.md']!)).toContain('nicht verfügbare Notiz');
  });

  it('Import mit Vorschau, Verweise und Bilder neu, keine unbemerkten Duplikate, Wiederholung gleich', async () => {
    const zip = (await get(ana, `/api/projects/${pid}/pages/package?root=${hb}`)).bytes;
    const pv = await upload(ana, other, 'Handbuch.zip', zip, 'preview=1');
    expect(pv.status).toBe(200);
    expect(pv.data).toMatchObject({ format: 'werft', images: 1, existing: 0 });
    expect(pv.data.pages.map((p: { title: string; depth: number }) => [p.title, p.depth])).toEqual([
      ['Handbuch', 0],
      ['Anreise', 1],
    ]);
    expect(await as(ana).get(`/api/projects/${other}/pages`).then((r) => r.data.items.length)).toBe(0);
    const opId = op();
    const r = await upload(ana, other, 'Handbuch.zip', zip, `opId=${opId}`);
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ created: 2, skipped: 0, images: 1 });
    expect((await upload(ana, other, 'Handbuch.zip', zip, `opId=${opId}`)).data).toEqual(r.data);
    const pages = (await as(ana).get(`/api/projects/${other}/pages`)).data.items as { id: string; title: string; parentId: string | null }[];
    const nhb = pages.find((p) => p.title === 'Handbuch')!;
    expect(nhb).toMatchObject({ noteDate: '2026-11-05', tags: ['Team'] });
    const nan = pages.find((p) => p.title === 'Anreise')!;
    expect(nan.parentId).toBe(nhb.id);
    expect((await as(ana).get(`/api/pages/${nhb.id}/backlinks`)).data.items.map((x: { title: string }) => x.title)).toEqual(['Anreise']);
    const md = await (await app.request(`/api/pages/${nhb.id}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(md).toContain(`[Anreise](/p/${other}/notizen?seite=${nan.id})`);
    expect(md).toMatch(/!\[Lageplan\]\(\/api\/doc-assets\/[0-9a-f-]{36}\)/);
    expect(md).toContain('- [x] Schlüssel abholen');
    // zweites Mal: Vorschau nennt die vorhandenen Seiten, „überspringen“ legt nichts an
    expect((await upload(ana, other, 'Handbuch.zip', zip, 'preview=1')).data).toMatchObject({ existing: 2 });
    expect((await upload(ana, other, 'Handbuch.zip', zip, `opId=${op()}`)).data).toMatchObject({ created: 0, skipped: 2 });
    expect((await upload(ana, other, 'Handbuch.zip', zip, `opId=${op()}&existing=copy`)).data).toMatchObject({ created: 2 });
    expect((await upload(gast, other, 'Handbuch.zip', zip, `opId=${op()}`)).status).toBe(403);
  });

  it('Markdown, HTML und Word einzeln; unsichere Pfade und aktive Inhalte fallen weg (gemeldet)', async () => {
    const md = '# Packliste\n\n- [x] Zelt\n- [ ] Kocher\n\n| Tag | Ort |\n|---|---|\n| Mo | Berg |\n\n![fremd](https://example.org/x.png)\n\n<script>alert(1)</script>\n';
    const pv = await upload(ana, other, 'packliste.md', strToU8(md), 'preview=1');
    expect(pv.data.pages[0].title).toBe('Packliste');
    expect(pv.data.unsupported).toEqual(expect.arrayContaining(['external-image', 'script']));
    const r = await upload(ana, other, 'packliste.md', strToU8(md), `opId=${op()}`);
    expect(r.data.created).toBe(1);
    const id = r.data.rootIds[0];
    const out = await (await app.request(`/api/pages/${id}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(out).toContain('- [x] Zelt');
    expect(out).toContain('| Mo | Berg |');
    expect(out).not.toContain('example.org');
    expect(out).not.toContain('alert');

    const html = '<html><head><title>Notfall</title></head><body><h1>Notfall</h1><p onclick="x()">Ruf <a href="javascript:alert(1)">hier</a> an</p><script>bad()</script><form><input></form></body></html>';
    const h = await upload(ana, other, 'notfall.html', strToU8(html), `opId=${op()}`);
    expect(h.data.created).toBe(1);
    const hout = await (await app.request(`/api/pages/${h.data.rootIds[0]}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(hout).toContain('Ruf');
    expect(hout).not.toContain('javascript');
    expect(hout).not.toContain('bad()');

    // Word: eigenes Export-Dokument wieder einlesen
    const rt = await import('../src/modules/docs/richtext.js');
    const docx = await rt.jsonToDocx({ type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Ablauf' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Erst ' }, { type: 'text', text: 'fett', marks: [{ type: 'bold' }] }] }] }, 'Ablauf', async () => null);
    const w = await upload(ana, other, 'Ablauf.docx', new Uint8Array(docx), `opId=${op()}`);
    expect(w.status).toBe(201);
    const wout = await (await app.request(`/api/pages/${w.data.rootIds[0]}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(wout).toContain('**fett**');

    // Pfade außerhalb des Pakets und verschachtelte Archive werden ignoriert
    const evil = zipSync({ '../boese.md': strToU8('# Böse\n'), 'ok/Seite.md': strToU8('# Gut\n\nText'), 'nest.zip': new Uint8Array([0x50, 0x4b, 3, 4]) });
    const e = await upload(ana, other, 'fremd.zip', evil, 'preview=1');
    expect(e.data.pages.map((p: { title: string }) => p.title)).toEqual(['Gut']);
    expect((await upload(ana, other, 'x.exe', strToU8('MZ'), 'preview=1')).status).toBe(422);
  });

  it('Sammelausgabe mit Inhaltsverzeichnis: Word immer, PDF mit Umwandler; nur Sichtbares', async () => {
    const d = await get(ben, `/api/projects/${pid}/pages/collection?format=docx`);
    expect(d.status).toBe(200);
    const z = unzipSync(d.bytes);
    const xml = strFromU8(z['word/document.xml']!);
    expect(xml).toContain('Inhalt');
    expect(xml).toContain('1  Handbuch');
    expect(xml).toContain('1.1  Anreise');
    expect(xml).not.toContain('Gehälter');
    expect(xml).not.toContain('4711');
    const { converter } = await import('../src/platform/office.js');
    if (converter()) {
      const pdf = await get(ana, `/api/projects/${pid}/pages/collection?root=${hb}`);
      expect(pdf.status).toBe(200);
      expect(strFromU8(pdf.bytes.subarray(0, 5))).toBe('%PDF-');
    }
  }, 120_000);

  it('N08: fremde Markdown-Pakete behalten ihre internen Verweise; unbekannte Ziele bleiben lesbar und werden gemeldet', async () => {
    const zip = zipSync({
      'Start.md': strToU8('# Start\n\nWeiter zur [Anreise](Anreise.md), zu [Unterlagen](teil/Unterlagen.md#liste), [Über uns](%C3%9Cber%20uns.md), [Fehlt](Fehlt.md), [Extern](https://example.org/x) und [oben](#start).\n'),
      'Anreise.md': strToU8('# Anreise\n\nZurück zum [Start](Start.md).\n'),
      'Über uns.md': strToU8('# Über uns\n\nText\n'),
      'teil/Unterlagen.md': strToU8('# Unterlagen\n\nSiehe [Start](../Start.md) und [Anreise](../Anreise).\n'),
    });
    const target = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fremdes Wiki' })).data.id as string;
    const pv = await upload(ana, target, 'wiki.zip', zip, 'preview=1');
    expect(pv.status).toBe(200);
    expect(pv.data.warnings).toEqual(['link:Start:Fehlt.md']);
    const r = await upload(ana, target, 'wiki.zip', zip, `opId=${op()}`);
    expect(r.status).toBe(201);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const rt = await import('../src/modules/docs/richtext.js');
    const pages = await db.select().from(schema.docPage).where(eq(schema.docPage.projectId, target));
    const byTitle = new Map(pages.map((p) => [p.title, p.id]));
    const content = async (title: string) => {
      const [c] = await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, byTitle.get(title)!));
      return rt.stateToJson(c!.state);
    };
    const linksOf = (j: import('@tiptap/core').JSONContent) => {
      const out: string[] = [];
      const walk = (n: import('@tiptap/core').JSONContent) => {
        if (n.type === 'werftPageLink') out.push(pages.find((p) => p.id === n.attrs?.pageId)?.title ?? '?');
        (n.content ?? []).forEach(walk);
      };
      walk(j);
      return out;
    };
    const start = await content('Start');
    expect(linksOf(start)).toEqual(['Anreise', 'Unterlagen', 'Über uns']);
    expect(JSON.stringify(start)).toContain('Fehlt (Fehlt.md)');
    expect(JSON.stringify(start)).toContain('https://example.org/x');
    expect(linksOf(await content('Anreise'))).toEqual(['Start']);
    expect(linksOf(await content('Unterlagen'))).toEqual(['Start', 'Anreise']);
    // Rückverweise entstehen wie beim Schreiben
    const back = ((await as(ana).get(`/api/pages/${byTitle.get('Start')}/backlinks`)).data.items as { title: string }[]).map((x) => x.title).sort();
    expect(back).toEqual(['Anreise', 'Unterlagen']);

    // Export → in Markdown bearbeitet → Import: das bearbeitete Markdown gilt, Verweise bleiben navigierbar
    const pa = await page('Paket A');
    const pb = await page('Paket B', { parentId: pa });
    await write(pa, [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }, { type: 'werftPageLink', attrs: { pageId: pb } }] }]);
    const exp = unzipSync((await get(ana, `/api/projects/${pid}/pages/package?root=${pa}`)).bytes);
    const mdA = Object.keys(exp).find((k) => k.endsWith('Paket A.md'))!;
    exp[mdA] = strToU8(strFromU8(exp[mdA]!) + '\nNeu in Markdown geschrieben.\n');
    const target2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Rundlauf' })).data.id as string;
    const pv2 = await upload(ana, target2, 'paket.zip', zipSync(exp), 'preview=1');
    expect(pv2.data.warnings).toEqual(['edited:Paket A']);
    expect((await upload(ana, target2, 'paket.zip', zipSync(exp), `opId=${op()}`)).status).toBe(201);
    const p2 = await db.select().from(schema.docPage).where(eq(schema.docPage.projectId, target2));
    const [ca] = await db.select().from(schema.docContent).where(eq(schema.docContent.pageId, p2.find((p) => p.title === 'Paket A')!.id));
    const ja = rt.stateToJson(ca!.state);
    expect(JSON.stringify(ja)).toContain('Neu in Markdown geschrieben.');
    pages.splice(0, pages.length, ...p2);
    expect(linksOf(ja)).toEqual(['Paket B']);
  });
});
