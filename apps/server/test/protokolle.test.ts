import { beforeAll, expect, it } from 'vitest';
import sharp from 'sharp';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0339: Protokolle vor Ort – Punkte, Fotos, Unterschriften, PDF in der Ablage, Mängel als Aufgaben */
dbDescribe('Protokolle vor Ort', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string, folderId: string, listId: string, admin: string;
  let ana: { cookie: string; id: string }, gina: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  const g = () => client(app, gina.cookie);
  const sig = async () => 'data:image/png;base64,' + (await sharp({ create: { width: 300, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: Buffer.from('<svg width="300" height="100"><path d="M10 80 C 60 10, 120 10, 290 70" stroke="black" stroke-width="4" fill="none"/></svg>') }]).png().toBuffer()).toString('base64');
  const photo = async (id: string, cookie = ana.cookie) => {
    const jpg = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#c2410c' } }).jpeg().toBuffer();
    const res = await app.request(`/api/inspections/${id}/photos?opId=${op()}`, { method: 'POST', headers: { cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'image/jpeg' }, body: new Uint8Array(jpg) });
    return { status: res.status, data: (await res.json()) as { id: string; width: number } };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ws = setup.workspaceId;
    admin = setup.cookie;
    ana = await inviteNewUser(app, setup.cookie, ws, 'protokoll@werft.test');
    const p = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Neubau' })).data;
    pid = p.id;
    await c().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    folderId = (await c().post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Abnahme' })).data.id;
    listId = (await c().get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const gi = (await c().post(`/api/projects/${pid}/guests`, { opId: op(), email: 'bauherr@kunde.test', access: 'view', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${gi.acceptUrl.split('/').pop()}/accept`, { name: 'Bauherr', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
  });

  it('Entwurf aus Vorlage, Fotos (verkleinert), Punkte bewerten; Gäste lesen nur', async () => {
    const r = await c().post(`/api/projects/${pid}/inspections`, { opId: op(), title: 'Abnahme Haus A', template: 'construction', folderId });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const d = r.data;
    expect(d.sections.length).toBeGreaterThan(3);
    expect(d.parties.map((p: { role: string }) => p.role)).toContain('Bauherrenseite');
    expect((await g().post(`/api/projects/${pid}/inspections`, { opId: op(), title: 'Gast', folderId })).status).toBe(403);
    expect((await g().get(`/api/inspections/${d.id}`)).status).toBe(200);

    const p = await photo(d.id);
    expect(p.status).toBe(201);
    expect(p.data.width).toBe(1600);
    expect((await photo(d.id, gina.cookie)).status).toBe(403);
    const sections = structuredClone(d.sections);
    sections[0].items[0].state = 'ok';
    sections[1].items[0] = { ...sections[1].items[0], state: 'defect', note: 'Riss in der Wand links neben der Tür', photos: [p.data.id] };
    sections[1].items[1].state = 'na';
    const fake = structuredClone(sections);
    fake[0].items[1].photos = ['00000000-0000-4000-8000-000000000000'];
    expect((await c().patch(`/api/inspections/${d.id}`, { opId: op(), expectedVersion: d.version, patch: { sections: fake } })).status).toBe(422);
    const parties = d.parties.map((x: { id: string; role: string }, i: number) => ({ ...x, name: ['Bauherr Beispiel', 'Rohbau Muster GmbH', ''][i] }));
    const up = await c().patch(`/api/inspections/${d.id}`, { opId: op(), expectedVersion: d.version, patch: { sections, parties, place: 'Musterstraße 1' } });
    expect(up.status, JSON.stringify(up.data)).toBe(200);
    expect(up.data.counts).toMatchObject({ ok: 1, defect: 1, na: 1 });
    expect((await c().patch(`/api/inspections/${d.id}`, { opId: op(), expectedVersion: d.version, patch: { notes: 'alt' } })).status).toBe(409);
    const img = await c().get(`/api/inspections/${d.id}/photos/${p.data.id}?size=thumb`);
    expect(img.res.headers.get('content-type')).toBe('image/jpeg');
  });

  it('Unterschreiben: PDF im Ordner, Mangel als Aufgabe mit Foto, danach unveränderlich', async () => {
    const [d] = (await c().get(`/api/projects/${pid}/inspections`)).data.items;
    const bauleitung = d.parties.find((x: { role: string }) => x.role === 'Bauleitung');
    expect((await c().post(`/api/inspections/${d.id}/sign`, { opId: op(), expectedVersion: d.version, signatures: [{ partyId: bauleitung.id, image: await sig() }] })).status).toBe(422);
    const body = { opId: op(), expectedVersion: d.version, signatures: await Promise.all(d.parties.slice(0, 2).map(async (x: { id: string }) => ({ partyId: x.id, image: await sig() }))), defectListId: listId };
    const s = await c().post(`/api/inspections/${d.id}/sign`, body);
    expect(s.status, JSON.stringify(s.data)).toBe(200);
    expect(s.data.state).toBe('signed');
    expect(s.data.signatures.map((x: { name: string }) => x.name)).toEqual(['Bauherr Beispiel', 'Rohbau Muster GmbH']);
    expect((await c().post(`/api/inspections/${d.id}/sign`, body)).data.fileId).toBe(s.data.fileId);

    const files = (await c().get(`/api/projects/${pid}/files?folder=${folderId}`)).data.files as { id: string; name: string }[];
    const pdf = files.find((f) => f.id === s.data.fileId)!;
    expect(pdf.name).toMatch(/^Abnahme Haus A \d{4}-\d{2}-\d{2}\.pdf$/);
    const raw = await app.request(`/api/files/${pdf.id}/download`, { headers: { cookie: ana.cookie, origin: 'http://localhost:3999' } });
    const bytes = Buffer.from(await raw.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.toString('latin1')).toContain('Unterschriften');

    expect(s.data.taskIds).toHaveLength(1);
    const task = (await c().get(`/api/projects/${pid}/tasks?state=open`)).data.items.find((t: { id: string }) => t.id === s.data.taskIds[0]);
    expect(task.title).toBe('Mangel: Mauerwerk und Beton');
    const att = (await c().get(`/api/tasks/${task.id}/attachments`)).data.items;
    expect(att).toHaveLength(1);
    expect(att[0].mime).toBe('image/jpeg');

    expect((await c().patch(`/api/inspections/${d.id}`, { opId: op(), expectedVersion: s.data.version, patch: { notes: 'später' } })).status).toBe(422);
    expect((await photo(d.id)).status).toBe(422);
    expect((await c().post(`/api/inspections/${d.id}/remove`, { opId: op() })).status).toBe(422);
  });

  it('Entwürfe lassen sich löschen; fremde Projekte sehen nichts', async () => {
    const d = (await c().post(`/api/projects/${pid}/inspections`, { opId: op(), title: 'Probe', template: 'apartment', folderId: null })).data;
    expect(d.sections.find((x: { title: string }) => x.title.startsWith('Zählerstände'))).toBeTruthy();
    expect((await c().post(`/api/inspections/${d.id}/remove`, { opId: op() })).status).toBe(200);
    expect((await c().get(`/api/inspections/${d.id}`)).status).toBe(404);
    const other = await inviteNewUser(app, admin, ws, 'fremd@werft.test');
    expect((await client(app, other.cookie).get(`/api/projects/${pid}/inspections`)).status).toBe(404);
    expect((await client(app, other.cookie).get(`/api/inspections/${d.id}`)).status).toBe(404);
  });
});
