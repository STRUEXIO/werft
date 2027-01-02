import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Unified search and responsibility filters', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, cookie: string, pid: string, ws: string, list: string, area: string, nested: string, secret: string;
  let member: { cookie: string; id: string }, outsider: { cookie: string; id: string }, me: string;
  const api = () => client(app, cookie);
  const search = (q = '', as = cookie) => client(app, as).get(`/api/search/full?project=${pid}&${q}`);
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); cookie = setup.cookie; ws = setup.workspaceId;
    me = (await api().get('/api/me')).data.user.id;
    pid = (await api().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Find things' })).data.id;
    const snap = (await api().get(`/api/projects/${pid}/snapshot`)).data; list = snap.lists[0].id;
    const settings = await api().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: snap.project.version, patch: { tools: ['docs', 'files', 'talk', 'journal', 'events', 'people', 'intake', 'approvals', 'goals', 'budget', 'resources'] } }); expect(settings.status, JSON.stringify(settings.data)).toBe(200);
    area = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Parent' })).data.id;
    nested = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Child', parentId: area })).data.id;
    secret = (await api().post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Private', private: true })).data.id;
    member = await inviteNewUser(app, cookie, ws, 'reader@werft.test'); await api().post(`/api/projects/${pid}/members`, { opId: op(), userId: member.id });
    outsider = await inviteNewUser(app, cookie, ws, 'outsider@werft.test');
    for (const [title, areaId] of [['Searchable note', nested], ['Searchable private', secret]] as const) expect((await api().post(`/api/projects/${pid}/pages`, { opId: op(), title, areaId })).status).toBe(201);
    expect((await api().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Searchable task 100%', listId: list, assigneeIds: [member.id], dueDate: '2027-01-20' })).status).toBe(201);
  });
  it('fills one batch across the previous cursor when earlier versions need indexing again', async () => {
    const { db } = await import('../src/platform/db/index.js');
    const { backfillFileSearch } = await import('../src/modules/files/searchText.js');
    const files: string[] = [];
    for (let i = 0; i < 10; i++) {
      const result = await api().post(`/api/projects/${pid}/files/text`, {
        opId: op(), name: 'Batch' + i + '.txt', folderId: null, content: 'IndexWrapMarker (100000) 73%_ready',
      });
      expect(result.status).toBe(201);
      files.push(result.data.file.id as string);
    }
    const clear = () => db.execute(sql`delete from file_search_text where version_id in
      (select current_version_id from file where id in (${sql.join(files.map(id => sql`${id}::uuid`), sql`,`)}))`);
    for (let pass = 0; pass < 2; pass++) {
      await clear();
      expect((await search('q=IndexWrapMarker')).data.items).toHaveLength(0);
      await backfillFileSearch();
      expect((await search('q=IndexWrapMarker')).data.items).toHaveLength(10);
    }
    expect((await search('q=(100000)')).data.items).toHaveLength(10);
    expect((await search('q=73%25_ready')).data.items).toHaveLength(10);
    expect((await search('q=INDEXWRAPMARKER')).data.items).toHaveLength(10);
    for (const id of files) await api().del(`/api/files/${id}`, { opId: op() });
  });

  it('matches only the current readable file version and never returns its body', async () => {
    const folder = (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Restricted', areaId: secret, parentId: null })).data;
    const file = (await api().post(`/api/projects/${pid}/files/text`, {
      opId: op(), name: 'Plakat.txt', folderId: folder.id, content: 'AktenprobeZwei confidential'
    })).data.file;
    const path = '/api/files/' + file.id;
    const hits = async (q: string, as = cookie) => (await search('q=' + q, as)).data.items;
    const first = await hits('aktenprobezwei');
    expect(first).toMatchObject([{ id: file.id, kind: 'file' }]);
    expect(JSON.stringify(first)).not.toContain('confidential');
    expect(await hits('AktenprobeZwei', member.cookie)).toEqual([]);
    const quick = '/api/search?q=AktenprobeZwei';
    expect(JSON.stringify((await api().get(quick)).data)).toContain(file.id);
    expect(JSON.stringify((await client(app, member.cookie).get(quick)).data)).not.toContain(file.id);
    const old = (await api().get(path + '/versions')).data.items[0].id;
    const { db } = await import('../src/platform/db/index.js');
    const { backfillFileSearch, decodeSearchText } = await import('../src/modules/files/searchText.js');
    expect(decodeSearchText(Buffer.from([0xff]))).toBeNull();
    expect(decodeSearchText(Buffer.from([65, 0]))).toBeNull();
    expect(decodeSearchText(Buffer.alloc(524289, 65))).toBeNull();
    await db.execute(sql`delete from file_search_text where version_id = ${old}`);
    expect(await hits('AktenprobeZwei')).toEqual([]);
    await backfillFileSearch();
    expect(await hits('AktenprobeZwei')).toHaveLength(1);
    expect((await api().put(path + '/text', { opId: op(), expectedVersion: file.version, content: 'ReplacementProbe' })).status).toBe(201);
    expect(await hits('AktenprobeZwei')).toEqual([]);
    expect(await hits('ReplacementProbe')).toHaveLength(1);
    expect((await api().post(path + '/versions/' + old + '/restore', { opId: op() })).status).toBe(200);
    expect(await hits('ReplacementProbe')).toEqual([]);
    expect(await hits('AktenprobeZwei')).toHaveLength(1);
    await api().del(path, { opId: op() });
    expect(await hits('AktenprobeZwei')).toEqual([]);
  });
  it.runIf(process.env.WERFT_TEST_OCR === '1')('indexes a local scan only after opt-in and respects file permissions and version changes', async () => {
    const { scanFixture } = await import('./scanFixture.js');
    const { backfillFileSearch } = await import('../src/modules/files/searchText.js');
    const folder = (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Scans', areaId: secret, parentId: null })).data;
    const bytes = await scanFixture();
    const upload = (path: string) => app.request(path + 'opId=' + op(), { method: 'POST', headers: {
      cookie, origin: 'http://localhost:3999', 'content-type': 'application/pdf',
      'x-file-name': 'Image.pdf', 'x-werft-upload': '1',
    }, body: new Blob([new Uint8Array(bytes)]) });
    const first = await upload(`/api/projects/${pid}/files?folder=${folder.id}&`);
    expect(first.status).toBe(201);
    const { file } = await first.json() as { file: { id: string } };
    const path = '/api/files/' + file.id;
    const status = async () => (await api().get(path + '/search-status')).data.status;
    const hits = async (as = cookie) => (await search('q=Geb%C3%A4ude', as)).data.items;
    try {
      vi.stubEnv('WERFT_PDF_OCR', 'off');
      await backfillFileSearch();
      expect(await status()).toBe('empty');
      expect(await hits()).toEqual([]);
      vi.stubEnv('WERFT_PDF_OCR', 'on');
      expect(await status()).toBe('ocr_pending');
      await backfillFileSearch();
      expect(await status()).toBe('ocr');
      expect(await hits()).toMatchObject([{ id: file.id, documentPage: 2, documentVersion: 1 }]);
      expect(await hits(member.cookie)).toEqual([]);
      expect((await search('q=appendix')).data.items).toEqual([]);
      expect((await upload(path + '/versions?')).status).toBe(201);
      expect(await hits()).toEqual([]);
      expect(await status()).toBe('pending');
    } finally {
      vi.unstubAllEnvs();
      await api().del(path, { opId: op() });
    }
  }, 30000);

  it.runIf(process.env.WERFT_PDFTOTEXT_BIN)('preserves the first matching PDF page and returns one file', async () => {
    const { PdfDoc } = await import('../src/platform/pdf.js');
    const { backfillFileSearch } = await import('../src/modules/files/searchText.js');
    const pdf = new PdfDoc('Record');
    pdf.text('Introduction');
    pdf.newPage();
    pdf.text('LighthouseMarker delivery');
    pdf.newPage();
    pdf.text('LighthouseMarker follow-up');
    const r = await app.request(`/api/projects/${pid}/files?opId=${op()}`, { method: 'POST', headers: {
      cookie, origin: 'http://localhost:3999', 'content-type': 'application/pdf',
      'x-file-name': 'Record.pdf', 'x-werft-upload': '1',
    }, body: new Blob([new Uint8Array(pdf.bytes({ title: 'Record' }))]) });
    expect(r.status).toBe(201);
    await backfillFileSearch();
    expect((await search('q=LighthouseMarker')).data.items).toMatchObject([
      { title: 'Record.pdf', documentVersion: 1, documentPage: 2, excerpt: expect.stringContaining('LighthouseMarker delivery') },
    ]);
  });

  it('shows slide positions only to authorized readers and excludes deleted presentations', async () => {
    const { slideFixture } = await import('./slideFixture.js');
    const { backfillFileSearch } = await import('../src/modules/files/searchText.js');
    const folder = (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Presentations', areaId: secret, parentId: null })).data;
    const bytes = slideFixture();
    const r = await app.request(`/api/projects/${pid}/files?folder=${folder.id}&opId=${op()}`, { method: 'POST', headers: {
      cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream',
      'x-file-name': 'Deck.pptx', 'x-werft-upload': '1',
    }, body: new Blob([new Uint8Array(bytes)]) });
    expect(r.status).toBe(201);
    const { file } = await r.json() as { file: { id: string } };
    await backfillFileSearch();
    expect((await search('q=OrchidMarker')).data.items).toMatchObject([{ id: file.id, documentSlide: 1, excerpt: 'OrchidMarker' }]);
    expect((await search('q=TulipMarker')).data.items).toMatchObject([{ id: file.id, documentSlide: 3, excerpt: 'TulipMarker' }]);
    expect((await search('q=TulipMarker', member.cookie)).data.items).toEqual([]);
    await api().del('/api/files/' + file.id, { opId: op() });
    expect((await search('q=TulipMarker')).data.items).toEqual([]);
  });

  it('returns one workbook hit with the first matching sheet only to authorized readers', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const { backfillFileSearch } = await import('../src/modules/files/searchText.js');
    const folder = (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Books', areaId: secret, parentId: null })).data;
    const bytes = zipSync({
      'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="North" r:id="a"/><sheet name="South" r:id="b"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="a" Target="worksheets/a.xml"/><Relationship Id="b" Target="worksheets/b.xml"/></Relationships>'),
      'xl/worksheets/a.xml': strToU8('<worksheet><sheetData><row><c><v>BudgetMarker</v></c></row></sheetData></worksheet>'),
      'xl/worksheets/b.xml': strToU8('<worksheet><sheetData><row><c><v>BudgetMarker SolarMarker</v></c></row></sheetData></worksheet>'),
    });
    const r = await app.request(`/api/projects/${pid}/files?folder=${folder.id}&opId=${op()}`, { method: 'POST', headers: {
      cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream',
      'x-file-name': 'Costs.xlsx', 'x-werft-upload': '1',
    }, body: new Blob([new Uint8Array(bytes)]) });
    expect(r.status).toBe(201);
    const { file } = await r.json() as { file: { id: string } };
    await backfillFileSearch();
    expect((await search('q=BudgetMarker')).data.items).toMatchObject([{ id: file.id, documentSheet: 'North', excerpt: 'BudgetMarker' }]);
    expect((await search('q=SolarMarker')).data.items).toMatchObject([{ id: file.id, documentSheet: 'South', excerpt: 'BudgetMarker SolarMarker' }]);
    expect((await search('q=SolarMarker', member.cookie)).data.items).toEqual([]);
    await api().del('/api/files/' + file.id, { opId: op() });
    expect((await search('q=SolarMarker')).data.items).toEqual([]);
  });

  it('indexes only current local Word content and limits excerpts to permitted full search results', async () => {
    const { Document, Packer, Paragraph, TextRun } = await import('docx');
    const { db } = await import('../src/platform/db/index.js');
    const { backfillFileSearch } = await import('../src/modules/files/searchText.js');
    const folder = (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Word files', areaId: secret, parentId: null })).data;
    const upload = async (term: string, fileId?: string) => {
      const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [
        new Paragraph({ children: [new TextRun(term), new TextRun('Marker private detail')] }),
      ] }] }));
      const path = fileId ? `/api/files/${fileId}/versions?` : `/api/projects/${pid}/files?folder=${folder.id}&`;
      const r = await app.request(path + 'opId=' + op(), { method: 'POST', headers: {
        cookie, origin: 'http://localhost:3999', 'content-type': 'application/octet-stream',
        'x-file-name': 'Notes.docx', 'x-werft-upload': '1',
      }, body: new Blob([new Uint8Array(bytes)]) });
      expect(r.status).toBe(201);
      return (await r.json() as { file: { id: string } }).file.id;
    };
    const id = await upload('Silver');
    const hits = async (term: string, as = cookie) => (await search('q=' + term, as)).data.items;
    const statusPath = '/api/files/' + id + '/search-status';
    expect((await api().get(statusPath)).data.status).toBe('pending');
    expect((await client(app, member.cookie).get(statusPath)).status).toBe(404);
    expect(await hits('SilverMarker')).toEqual([]);
    expect(await hits('Notes.docx')).toMatchObject([{ id }]);
    await backfillFileSearch();
    expect((await api().get(statusPath)).data.status).toBe('ready');
    expect(await hits('silvermarker')).toMatchObject([{ id, excerpt: 'SilverMarker private detail' }]);
    expect(await hits('SilverMarker', member.cookie)).toEqual([]);
    const quick = JSON.stringify((await api().get('/api/search?q=SilverMarker')).data);
    expect(quick).toContain(id);
    expect(quick).not.toContain('private detail');
    const path = '/api/files/' + id;
    const old = (await api().get(path + '/versions')).data.items[0].id;
    await upload('Amber', id);
    expect(await hits('SilverMarker')).toEqual([]);
    expect(await hits('AmberMarker')).toEqual([]);
    await backfillFileSearch();
    expect(await hits('AmberMarker')).toHaveLength(1);
    expect(await db.execute(sql`select version_id from file_search_text where version_id=${old}`)).toHaveLength(0);
    expect((await api().post(path + '/versions/' + old + '/restore', { opId: op() })).status).toBe(200);
    expect(await hits('AmberMarker')).toEqual([]);
    await backfillFileSearch();
    expect(await hits('SilverMarker')).toHaveLength(1);
    await api().del(path, { opId: op() });
    expect(await hits('SilverMarker')).toEqual([]);
  });

  it('searches enabled sources, literal text and creator filters with stable cross-type pagination', async () => {
    const all = await search('q=Searchable'); expect(all.status, JSON.stringify(all.data)).toBe(200); expect(all.data.items).toHaveLength(3);
    expect((await search('q=100%25')).data.items.map((i: any) => i.title)).toEqual(['Searchable task 100%']);
    expect((await search(`person=${member.id}&relation=responsible`)).data.items.map((i: any) => i.kind)).toEqual(['task']);
    expect((await search(`person=${me}&relation=created&q=Searchable`)).data.items).toHaveLength(3);
    const first = await search('q=Searchable&limit=1'); expect(first.data.items).toHaveLength(1); expect(first.data.next).toBeTruthy();
    const second = await search(`q=Searchable&limit=2&cursor=${encodeURIComponent(first.data.next)}`); expect(second.status).toBe(200); expect(new Set([...first.data.items, ...second.data.items].map((i: any) => i.id)).size).toBe(3);
    expect((await search(`q=different&cursor=${encodeURIComponent(first.data.next)}`)).status).toBe(400);
    expect((await search('cursor=bad')).status).toBe(400);
    expect((await search('from=2027-02-01&to=2027-01-01')).status).toBe(400);
    expect((await search('dateField=due&from=2027-01-20&to=2027-01-20')).data.items.map((i: any) => i.kind)).toEqual(['task']);
  });
  it('keeps task and page visibility separate for concurrent palette searches', async () => {
    const cases = [
      [cookie, ['Searchable note', 'Searchable private'], ['Searchable task 100%']],
      [member.cookie, ['Searchable note'], ['Searchable task 100%']],
      [outsider.cookie, [], []],
    ] as const;
    await Promise.all(cases.map(async ([session, pages, tasks]) => {
      const result = await client(app, session).get('/api/search?q=Searchable');
      expect(result.status).toBe(200);
      const titles = (hits: { title: string }[]) => hits.map(hit => hit.title).sort();
      expect(titles(result.data.pages)).toEqual(pages);
      expect(titles(result.data.tasks)).toEqual(tasks);
    }));
  });
  it('resolves inclusive and exact areas and protects content, activities, options and membership', async () => {
    expect((await search(`area=${area}`)).data.items.map((i: any) => i.title)).toEqual(['Searchable note']);
    expect((await search(`area=${area}!`)).data.items).toEqual([]);
    const scopedActivity = await search(`mode=activities&area=${area}&tool=docs&person=me`); expect(scopedActivity.status, JSON.stringify(scopedActivity.data)).toBe(200); expect(scopedActivity.data.items.length).toBeGreaterThan(0);
    const visible = await search('q=Searchable', member.cookie); expect(visible.status).toBe(200); expect(visible.data.items.map((i: any) => i.title)).not.toContain('Searchable private');
    expect((await search(`area=${secret}`, member.cookie)).status).toBe(404);
    const options = await client(app, member.cookie).get(`/api/search/options?project=${pid}`); expect(options.data.areas.some((a: any) => a.id === secret)).toBe(false);
    const activities = await search('mode=activities&q=Searchable', member.cookie); expect(activities.status, JSON.stringify(activities.data)).toBe(200); expect(JSON.stringify(activities.data)).not.toContain('Searchable private');
    expect(activities.data.items.length).toBeGreaterThan(0); expect(activities.data.items.some((i: any) => i.target?.title === 'Searchable note')).toBe(true);
    expect((await search('', outsider.cookie)).status).toBe(404);
    expect((await client(app).get('/api/search/full')).status).toBe(401);
    const global = await client(app, outsider.cookie).get('/api/search/full?q=Searchable'); expect(global.data.items).toEqual([]);
  });
  it('filters before table paging and returns scoped list totals, including unassigned and multiple assignees', async () => {
    const { db, schema: s } = await import('../src/platform/db/index.js');
    const original = (await db.select().from(s.task).where(eq(s.task.projectId, pid)).limit(1))[0]!;
    const rows = Array.from({ length: 225 }, (_, i) => ({ ...original, id: crypto.randomUUID(), title: `Pagination ${i}`, number: 1000 + i, createdBy: me, createdAt: new Date(), updatedAt: new Date(), completedAt: null, archivedAt: null, description: null, recurrence: null, version: 1 }));
    // Insert real records with deliberately late matches, beyond the normal first task page.
    await db.insert(s.task).values(rows);
    await db.insert(s.taskAssignee).values(rows.slice(205).map(t => ({ projectId: pid, taskId: t.id, userId: member.id })));
    const r = await api().get(`/api/projects/${pid}/table?state=open&assignee=${member.id}&limit=10&sort=position`); expect(r.status, JSON.stringify(r.data)).toBe(200); expect(r.data.total).toBe(21); expect(r.data.items).toHaveLength(10); expect(r.data.listCounts).toEqual([{ listId: list, total: 21 }]);
    const next = await api().get(`/api/projects/${pid}/table?state=open&assignee=${member.id}&limit=100&offset=10`); expect(next.data.items).toHaveLength(11);
    const empty = await api().get(`/api/projects/${pid}/table?assignee=${member.id}&area=${area}`); expect(empty.data.total).toBe(0); expect(empty.data.listCounts).toEqual([]);
    const mine = await api().get(`/api/projects/${pid}/table?assignee=me`); expect(mine.status).toBe(200); expect(mine.data.total).toBe(0);
    const none = await api().get(`/api/projects/${pid}/table?state=open&assignee=none`); expect(none.data.total).toBe(205);
    let cursor: string | null = null; const ids: string[] = [];
    do { const page = await search('q=Pagination&limit=40' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')); expect(page.status).toBe(200); ids.push(...page.data.items.map((i: any) => i.id)); cursor = page.data.next; } while (cursor);
    expect(ids).toHaveLength(225); expect(new Set(ids).size).toBe(225);
    await db.insert(s.taskAssignee).values({ projectId: pid, taskId: original.id, userId: me });
    expect((await api().get(`/api/projects/${pid}/table?assignee=me`)).data.total).toBe(1);
    await db.update(s.task).set({ completedAt: new Date() }).where(eq(s.task.id, rows[224]!.id));
    const completed = await api().get(`/api/projects/${pid}/table?state=done&assignee=${member.id}`); expect(completed.data.total).toBe(1); expect(completed.data.listCounts).toEqual([{ listId: list, total: 1 }]);
    const closedSearch=await search(`state=done&person=${member.id}`);expect(closedSearch.status,JSON.stringify(closedSearch.data)).toBe(200);expect(closedSearch.data.items).toHaveLength(1);
    expect((await search(`state=open&person=${member.id}`)).data.items).toHaveLength(20);
  });
  it('counts matching children independently of their parent and excludes archived families', async () => {
    const { db, schema: s } = await import('../src/platform/db/index.js');
    const create = (title: string, parentId?: string) => api().post(`/api/projects/${pid}/tasks`, {
      opId: op(), title, listId: list, parentId, assigneeIds: [parentId ? me : member.id],
    });
    const parent = (await create('Launch plan')).data;
    const child = (await create('Prepare copy', parent.id)).data;
    const url = `/api/projects/${pid}/table?assignee=me&q=Prepare`;
    expect((await api().get(url)).data.total).toBe(0);
    const filtered = () => api().get(url + '&subtasks=1');
    expect((await filtered()).data).toMatchObject({
      total: 1, listCounts: [{ listId: list, total: 1 }],
      items: [{ id: child.id, parentTitle: 'Launch plan' }],
    });
    await db.update(s.task).set({ archivedAt: new Date() }).where(eq(s.task.id, parent.id));
    expect((await filtered()).data.total).toBe(0);
  });
  it('returns comment excerpts only for readable tasks', async () => {
    const hidden = (await api().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Restricted', areaId: secret })).data.id;
    for (const [listId, body] of [[list, 'Reviewmarker public'], [hidden, 'Reviewmarker confidential']]) {
      const task = await api().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Review', listId });
      expect(task.status).toBe(201);
      expect((await api().post(`/api/tasks/${task.data.id}/comments`, { opId: op(), body })).status).toBe(201);
    }
    const query = 'q=Reviewmarker';
    expect((await search(query)).data.items).toHaveLength(2);
    expect((await search(query, member.cookie)).data.items).toMatchObject([{ kind: 'comment', excerpt: 'Reviewmarker public' }]);
  });
  it('resolves current locations after moves and never discloses a private destination', async () => {
    const page = (await api().post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Moved note', areaId: nested })).data;
    const location = (kind: string, id: string, as = cookie) => client(app, as).get(`/api/search/location?project=${pid}&kind=${kind}&id=${id}`);
    expect((await location('page', page.id)).data).toMatchObject({ id: page.id, areaId: nested });
    const moved = await api().post(`/api/pages/${page.id}/area-move`, { opId: op(), expectedVersion: page.version, sourceAreaId: nested, areaId: secret }); expect(moved.status).toBe(200);
    expect((await location('page', page.id)).data.areaId).toBe(secret);
    expect((await location('page', page.id, member.cookie)).status).toBe(404);
    expect((await location('task', page.id)).status).toBe(404);
    const folder = (await api().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Location folder', areaId: nested, parentId: null })).data;
    const file = (await api().post(`/api/projects/${pid}/files/text`, { opId: op(), name: 'location.txt', folderId: folder.id, content: 'Text' })).data.file;
    expect((await location('file', file.id)).data).toMatchObject({ areaId: nested, containerId: folder.id });
    expect((await location('folder', folder.id)).data.areaId).toBe(nested);
  });
  it('honours contact permission, tool restrictions, assigned-only scope and active workspace membership', async () => {
    const { db, schema: s } = await import('../src/platform/db/index.js');
    const memberWhere = and(eq(s.projectMember.projectId, pid), eq(s.projectMember.userId, member.id));
    const contact = await api().post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Protected contact', email: 'fiction@example.test' }); expect(contact.status).toBe(201);
    expect((await search('kind=contact')).data.items).toHaveLength(1);
    expect((await search('kind=contact', member.cookie)).data.items).toEqual([]);
    expect((await search('mode=activities&tool=people', member.cookie)).data.items).toEqual([]);
    await db.update(s.projectMember).set({ guestAccess: 'execute', guestOnlyAssigned: true, scopeCreated: false, scopeMaterial: false }).where(memberWhere);
    const limited = await search('q=Searchable', member.cookie); expect(limited.status).toBe(200); expect(limited.data.items.map((i: any) => i.kind)).toEqual(['task']);
    const taskId = limited.data.items[0].id;
    const table = await client(app, member.cookie).get(`/api/projects/${pid}/table?state=all&assignee=me`); expect(table.data.items.some((i: any) => i.id === taskId)).toBe(true);
    await db.update(s.projectMember).set({ guestAccess: null, guestOnlyAssigned: false, scopeMaterial: true, guestTools: [] }).where(memberWhere);
    expect((await search('q=Searchable', member.cookie)).data.items.every((i: any) => i.kind === 'task')).toBe(true);
    await db.update(s.workspaceMember).set({ suspended: true }).where(and(eq(s.workspaceMember.workspaceId, ws), eq(s.workspaceMember.userId, member.id)));
    expect((await search('', member.cookie)).status).toBe(404);
    expect((await client(app, member.cookie).get('/api/search/full')).data.items).toEqual([]);
    expect((await client(app, member.cookie).get('/api/search/options')).data.projects).toEqual([]);
    await db.update(s.workspaceMember).set({ suspended: false }).where(and(eq(s.workspaceMember.workspaceId, ws), eq(s.workspaceMember.userId, member.id)));
    await db.update(s.projectMember).set({ role: 'guest', guestAccess: 'view', guestWhole: true, guestUntil: '2000-01-01' }).where(memberWhere);
    expect((await search('', member.cookie)).status).toBe(404);
    expect((await client(app, member.cookie).get('/api/search/full')).data.items).toEqual([]);
  });

  it('filters hidden rows before the palette limit and merges tied projects consistently across plans', async () => {
    const { db, schema: s } = await import('../src/platform/db/index.js');
    const create = async (name: string) => {
      const projectId = (await api().post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data.id;
      expect((await api().post(`/api/projects/${projectId}/members`, { opId: op(), userId: member.id })).status).toBe(201);
      return projectId;
    };
    const second = await create('Second palette project');
    const batch = async (id: string, prefix: string, listId?: string) => {
      const response = await api().post(`/api/projects/${id}/tasks/bulk`, {
        opId: op(), listId, titles: Array.from({ length: 25 }, (_, i) => `PaletteMerge ${prefix} ${i}`),
      });
      return response.data.items.map((row: { id: string }) => row.id) as string[];
    };
    const firstIds = await batch(pid, 'first');
    const secondIds = await batch(second, 'second');
    await db.update(s.task).set({ updatedAt: new Date('2026-01-01') }).where(sql`${s.task.title} like 'PaletteMerge%'`);
    const hidden = (await api().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Private palette', areaId: secret })).data.id;
    const hiddenIds = await batch(pid, 'hidden', hidden);
    await db.update(s.task).set({ updatedAt: new Date('2026-02-01') }).where(sql`${s.task.title} like 'PaletteMerge hidden%'`);
    const palette = async (suffix = '') => {
      const result = await client(app, member.cookie).get('/api/search?q=PaletteMerge' + suffix);
      expect(result.status).toBe(200);
      return result.data.tasks.map((t: { id: string }) => t.id);
    };
    const lead = await api().get('/api/search?q=PaletteMerge');
    expect(lead.data.tasks.map((t: { id: string }) => t.id)).toEqual(hiddenIds.sort().slice(0, 20));
    const expected = [...firstIds, ...secondIds].sort().slice(0, 20);
    expect(await palette()).toEqual(expected);
    expect(await palette('&project=' + pid)).toEqual(firstIds.sort().slice(0, 20));
    for (let i = 0; i < 7; i++) await create('Extra project ' + i);
    expect(await palette()).toEqual(expected);
  });

  it('keeps explicit archived-project entry locations readable while global search stays focused on active projects',async()=>{
    const {db,schema:s}=await import('../src/platform/db/index.js');
    const [page]=await db.select().from(s.docPage).where(eq(s.docPage.projectId,pid)).limit(1);
    await db.update(s.project).set({archivedAt:new Date()}).where(eq(s.project.id,pid));
    const r=await api().get(`/api/search/location?project=${pid}&kind=page&id=${page!.id}`);expect(r.status).toBe(200);expect(r.data.areaId).toBe(page!.areaId);
    expect((await search('kind=page')).data.items.length).toBeGreaterThan(0);
    expect((await api().get('/api/search/full?q=Pagination')).data.items).toEqual([]);
  });
});
