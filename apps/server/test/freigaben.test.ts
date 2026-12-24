import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { key: string; type: string; id: string; state: string; title: string; target: { kind: string; id: string; gone: boolean }; versionNumber: number | null; responsibleId: string | null; text: string | null; earlier: number; changedSince: boolean };

/**
 * W4 (ADR 0071): Freigaben-Register aus bestehenden Abnahmen und Gesprächsentscheidungen – kein zweites Modell.
 * Filter „Wartet auf mich / Im Projekt offen / Entschieden“, nur Sichtbares (auch in den Zählern), gelöschter Inhalt
 * bleibt als Nachweis, ersetzte Entscheidungen werden gezählt, nicht überschrieben.
 */
dbDescribe('Freigaben-Register (W4)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let intern: string;
  const as = (u: User) => client(app, u.cookie);
  const reg = async (u: User, filter: string, area?: string) => (await as(u).get(`/api/projects/${pid}/register?filter=${filter}${area ? `&area=${area}` : ''}`)).data as { counts: Record<string, number>; items: Item[] };
  const upload = (u: User, url: string, name: string, body: string) =>
    Promise.resolve(
      app.request(`${url}${url.includes('?') ? '&' : '?'}opId=${op()}`, {
        method: 'POST',
        headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => ({ status: r.status, data: await r.json() }));
  const ask = (u: User, kind: string, targetId: string, approverId: string, dueDate?: string) => as(u).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind, targetId, approverId, ...(dueDate ? { dueDate } : {}) });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Plakat' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files', 'docs', 'talk', 'approvals'] } });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = area.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'comment', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kira Kundin', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('Abnahmen und Entscheidungen erscheinen je Filter; „Wartet auf mich“ nur für die angefragte Person', async () => {
    const f = await upload(ana, `/api/projects/${pid}/files`, 'Plakat.txt', 'Fassung 1');
    const a1 = await ask(ana, 'file', f.data.file.id, gast.id, '2026-11-20');
    expect(a1.status).toBe(201);
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Text prüfen' })).data;
    await ask(ana, 'task', task.id, ben.id);
    // Thema mit „Entscheidung nötig“ (offen) und eines mit zwei Entscheidungen (die neueste zählt, eine ersetzt)
    const open = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: open, title: 'Welches Papier?', body: 'matt oder glänzend', decisionNeeded: true });
    const done = randomUUID();
    await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: done, title: 'Schrift', body: '?' });
    await as(ana).post(`/api/topics/${done}/decisions`, { opId: op(), id: randomUUID(), text: 'Inter' });
    await new Promise((r) => setTimeout(r, 20));
    await as(ana).post(`/api/topics/${done}/decisions`, { opId: op(), id: randomUUID(), text: 'Source Sans' });

    const g = await reg(gast, 'mine');
    expect(g.items.map((x) => x.title)).toEqual(['Plakat.txt']);
    expect(g.items[0]).toMatchObject({ type: 'approval', state: 'pending', versionNumber: 1, responsibleId: gast.id });
    expect((await reg(ben, 'mine')).items.map((x) => x.title)).toEqual(['Text prüfen']);
    const o = await reg(ana, 'open');
    expect(o.counts).toEqual({ mine: 0, open: 3, decided: 1 });
    expect(o.items.map((x) => x.title)).toEqual(['Plakat.txt', 'Text prüfen', 'Welches Papier?']); // mit Frist zuerst
    expect(o.items.find((x) => x.type === 'decision')).toMatchObject({ state: 'open', target: { kind: 'topic', id: open } });
    const d = await reg(ana, 'decided');
    expect(d.items).toEqual([expect.objectContaining({ type: 'decision', state: 'decided', title: 'Schrift', text: 'Source Sans', earlier: 1, responsibleId: ana.id })]);
  });

  it('Entscheiden über das Register wirkt wie am Inhalt; neue Fassung → „seitdem geändert“', async () => {
    const id = (await reg(gast, 'mine')).items[0]!.id;
    expect((await as(gast).post(`/api/approvals/${id}/decide`, { opId: op(), decision: 'approved' })).status).toBe(200);
    const fileId = (await reg(ana, 'decided')).items.find((x) => x.type === 'approval')!.target.id;
    await upload(ana, `/api/files/${fileId}/versions`, 'Plakat.txt', 'Fassung 2');
    expect((await reg(ana, 'decided')).items.find((x) => x.type === 'approval')).toMatchObject({ state: 'approved', versionNumber: 1, changedSince: true });
    expect((await reg(gast, 'mine')).counts.mine).toBe(0);
  });

  it('nur Sichtbares, auch in den Zählern; Bereichsfilter; gelöschter Inhalt bleibt als Nachweis', async () => {
    // geheime Abnahme und geheimes Thema im Team-Bereich
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Kalkulation', areaId: intern })).data;
    const secret = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Marge festlegen', listId: list.id })).data;
    expect((await ask(ana, 'task', secret.id, ben.id)).status).toBe(422); // Ben sieht den Team-Bereich nicht
    const lead2 = (await as(ana).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Rabatt?', body: 'intern', areaId: intern, decisionNeeded: true })).status;
    expect(lead2).toBe(201);
    const anaOpen = await reg(ana, 'open');
    expect(anaOpen.items.map((x) => x.title)).toContain('Rabatt?');
    for (const u of [ben, gast]) {
      const r = await reg(u, 'open');
      expect(r.items.map((x) => x.title)).not.toContain('Rabatt?');
      expect(r.counts.open).toBe((anaOpen.counts.open ?? 0) - 1);
    }
    expect((await reg(ana, 'open', intern)).items.map((x) => x.title)).toEqual(['Rabatt?']);
    expect((await reg(ana, 'open', 'allgemein')).items.map((x) => x.title)).not.toContain('Rabatt?');
    // Aufgabe mit offener Abnahme löschen → Nachweis bleibt, ohne Sprung
    const t = (await reg(ana, 'open')).items.find((x) => x.title === 'Text prüfen')!;
    const cur = (await as(ana).get(`/api/tasks/${t.target.id}`)).data;
    await as(ana).del(`/api/tasks/${t.target.id}`, { opId: op(), expectedVersion: cur.version });
    expect((await reg(ana, 'open')).items.find((x) => x.title === 'Text prüfen')).toMatchObject({ target: { gone: true } });
    // Gäste sehen das Register, Fremde nicht
    expect((await client(app).get(`/api/projects/${pid}/register`)).status).toBe(401);
  });
});
