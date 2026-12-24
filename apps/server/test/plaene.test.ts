import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0357: plans tool – drawing, background picture, PDF, copies, share link, rights */
dbDescribe('Plans (seat, spatial, location plans)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, pid: string, ws: string;
  let ana: { cookie: string; id: string }, gast: { cookie: string };
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const upload = (u: { cookie: string }, id: string, body: Uint8Array) =>
    app.request(`/api/projects/${pid}/plans/${id}/background?opId=${op()}`, { method: 'POST', headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'x-werft-upload': '1', 'content-type': 'application/octet-stream' }, body: body as unknown as BodyInit });
  const el = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ id, kind, x: 300, y: 200, w: 120, h: 120, ...extra });
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    ana = await inviteNewUser(app, s.cookie, ws, 'saal@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'plans'] } });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'technik@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Technik', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res) };
  });

  let planId: string;
  it('Create and draw; duplicate elements rejected; guests see, do not draw', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/plans`, { opId: op(), id: randomUUID(), title: 'Festzelt', elements: [el('t1', 'round', { seats: 8, label: 'Tisch 1' }), el('b', 'stage', { x: 600, w: 300, h: 80, label: 'Bühne', who: 'Licht & Ton GmbH' })] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data).toMatchObject({ width: 1200, height: 800, grid: true, backgroundUrl: null });
    planId = r.data.id;
    const dup = await as(ana).patch(`/api/projects/${pid}/plans/${planId}`, { opId: op(), expectedVersion: 1, patch: { elements: [el('a', 'marker'), el('a', 'marker')] } });
    expect(dup.status).toBe(422);
    const u = await as(ana).patch(`/api/projects/${pid}/plans/${planId}`, { opId: op(), expectedVersion: 1, patch: { elements: [...r.data.elements, el('m1', 'marker', { x: 50, y: 50, w: 24, h: 24, label: 'Erste Hilfe', color: 'red' }), el('row', 'row', { w: 400, h: 20, seats: 12, rot: 90 })] } });
    expect(u.status, JSON.stringify(u.data)).toBe(200);
    expect(u.data.elements).toHaveLength(4);
    const list = await as(gast).get(`/api/projects/${pid}/plans`);
    expect(list.status).toBe(200);
    expect(list.data).toMatchObject({ canDraw: false, items: [{ title: 'Festzelt' }] });
    expect((await as(gast).patch(`/api/projects/${pid}/plans/${planId}`, { opId: op(), expectedVersion: 2, patch: { title: 'X' } })).status).toBe(403);
    expect((await as(ana).get(`/api/projects/${pid}/plans`)).data.canDraw).toBe(true);
  });

  it('Background: image becomes JPEG, plan takes over the aspect ratio; PDF with legend', async () => {
    const png = await sharp({ create: { width: 900, height: 450, channels: 4, background: { r: 200, g: 220, b: 255, alpha: 0.5 } } }).png().toBuffer();
    const r = await upload(ana, planId, new Uint8Array(png));
    const d = (await r.json()) as { width: number; height: number; grid: boolean; backgroundUrl: string };
    expect(r.status, JSON.stringify(d)).toBe(200);
    expect(d).toMatchObject({ width: 1200, height: 600, grid: false });
    const bg = await app.request(d.backgroundUrl, { headers: { cookie: gast.cookie } });
    expect(bg.status).toBe(200);
    expect(bg.headers.get('content-type')).toBe('image/jpeg');
    expect((await upload(ana, planId, new TextEncoder().encode('kein Bild'))).status).toBe(422);
    expect((await upload(gast, planId, new Uint8Array(png))).status).toBe(403);
    const pdf = await app.request(`/api/projects/${pid}/plans/${planId}/pdf`, { headers: { cookie: ana.cookie } });
    expect(pdf.status).toBe(200);
    const text = Buffer.from(await pdf.arrayBuffer()).toString('latin1');
    expect(text.startsWith('%PDF')).toBe(true);
    expect(text).toContain('Legende');
    expect(text).toContain('Erste Hilfe');
    expect(text).toContain('/Subtype /Image');
    expect(text).toContain('1 Tisch \\267 1 Stuhlreihe \\267 20 Pl');
  });

  it('Copy with own background; Delete; Remove background', async () => {
    const c = await as(ana).post(`/api/projects/${pid}/plans/${planId}/copy`, { opId: op(), title: 'Festzelt Sonntag' });
    expect(c.status, JSON.stringify(c.data)).toBe(201);
    expect(c.data.backgroundUrl).not.toBeNull();
    expect(c.data.elements).toHaveLength(4);
    const off = await as(ana).post(`/api/projects/${pid}/plans/${c.data.id}/background/remove`, { opId: op() });
    expect(off.data).toMatchObject({ backgroundUrl: null, grid: true });
    // the original keeps its picture
    expect((await app.request(`/api/projects/${pid}/plans/${planId}/background`, { headers: { cookie: ana.cookie } })).status).toBe(200);
    expect((await as(ana).post(`/api/projects/${pid}/plans/${c.data.id}/remove`, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${pid}/plans/${c.data.id}`)).status).toBe(404);
  });

  it('Link: Plan with background and PDF; rests without tools', async () => {
    const s = await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'plan', targetId: planId });
    expect(s.status, JSON.stringify(s.data)).toBe(201);
    const token = s.data.url.split('/').pop();
    const view = (await (await app.request(`/api/s/${token}`)).json()) as { kind: string; plan: { title: string; elements: unknown[]; backgroundUrl: string; pdfUrl: string } };
    expect(view.kind).toBe('plan');
    expect(view.plan).toMatchObject({ title: 'Festzelt' });
    expect(view.plan.elements).toHaveLength(4);
    expect((await app.request(view.plan.backgroundUrl)).status).toBe(200);
    expect((await app.request(view.plan.pdfUrl)).headers.get('content-type')).toBe('application/pdf');
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    expect((await app.request(`/api/s/${token}`)).status).toBe(404);
  });

  it('Part 2: Tables of the guest list – occupancy without name in the plan, in the link and in the PDF; names only with personal rights', async () => {
    const eventId = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Festabend', when: { allDay: false, startDay: '2027-06-05', startTime: '18:00', endTime: '23:00' } })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'plans', 'people'] } });
    const keys: string[] = [];
    for (const [name, menu] of [['Anna Braun', 'Fleisch'], ['Ben Braun', 'Vegetarisch'], ['Carla Weiß', 'Fleisch']] as const) {
      const ct = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name })).data.contact;
      const r = (await as(ana).post(`/api/events/${eventId}/registrations`, { opId: op(), id: randomUUID(), contactId: ct.id, state: 'confirmed' })).data;
      await as(ana).patch(`/api/projects/${pid}/registrations/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { menu } });
      keys.push(r.id);
    }
    const s0 = await as(ana).patch(`/api/events/${eventId}/seating`, { opId: op(), expectedVersion: 0, patch: { menus: ['Fleisch', 'Vegetarisch'], tables: [{ id: 'tA', name: 'Familie', seats: 8, shape: 'round' }], places: { [keys[0]!]: 'tA', [keys[1]!]: 'tA' } } });
    expect(s0.status, JSON.stringify(s0.data)).toBe(200);
    const plan = await as(ana).post(`/api/projects/${pid}/plans`, { opId: op(), title: 'Saal Festabend', eventId, elements: [el('x', 'round', { seats: 4, label: 'egal', tableId: 'tA' }), el('y', 'round', { x: 600, tableId: 'tA' })] });
    expect(plan.status).toBe(422);
    const ok = await as(ana).post(`/api/projects/${pid}/plans`, { opId: op(), title: 'Saal Festabend', eventId, elements: [el('x', 'round', { seats: 4, label: 'egal', tableId: 'tA' })] });
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
    expect(ok.data.seating).toMatchObject({ unseated: 1, tables: [{ id: 'tA', name: 'Familie', seats: 8, taken: 2, choices: { Fleisch: 1, Vegetarisch: 1 } }] });
    // the guest (no person data) sees numbers, never names
    const g = (await as(gast).get(`/api/projects/${pid}/plans/${ok.data.id}`)).data;
    expect(JSON.stringify(g)).not.toContain('Anna');
    expect(g.seating.tables[0].taken).toBe(2);
    // PDF: names with the people right, not for the guest
    const text = async (cookie: string) => Buffer.from(await (await app.request(`/api/projects/${pid}/plans/${ok.data.id}/pdf`, { headers: { cookie } })).arrayBuffer()).toString('latin1');
    const lead = await text(ana.cookie);
    expect(lead).toContain('Anna Braun, Ben Braun');
    expect(lead).toContain('2/8');
    const guestPdf = await text(gast.cookie);
    expect(guestPdf).not.toContain('Anna');
    expect(guestPdf).toContain('Fleisch 1');
    // link: numbers only
    const s = await as(ana).post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'plan', targetId: ok.data.id });
    const view = await (await app.request(`/api/s/${s.data.url.split('/').pop()}`)).text();
    expect(view).not.toContain('Anna');
    expect(view).toContain('"taken":2');
  });

  it('Templates bring plans (wedding: seating plan with setup on the event)', async () => {
    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T88/install`, { opId: op(), name: 'Hochzeit Klein', anchors: {}, roles: {}, modules: [] });
    expect(r.status, JSON.stringify(r.data).slice(0, 300)).toBe(201);
    const list = (await as(ana).get(`/api/projects/${r.data.id}/plans`)).data.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Sitzplan' });
    expect(list[0].eventId).toBeTruthy();
    expect(list[0].elements.filter((e: { kind: string }) => e.kind === 'round')).toHaveLength(8);
  });
});
