import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0129 (Nachprüfung 0.111 U05): lebende Einbettungen – die Seite speichert nur Verweise, jede Person sieht nur, was
 * sie selbst sehen darf, nie aus einem anderen Projekt; Export friert den Stand mit Datum und Quelle ein, Freigabelinks
 * und gespeichertes HTML zeigen nur einen Hinweis.
 */
dbDescribe('Lebende Einbettungen in Notizen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let gast: User;
  let pid: string;
  let other: string;
  let listId: string;
  let otherList: string;
  let pageId: string;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data;
    pid = p.id;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs', 'budget', 'files'] } });
    listId = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    for (const title of ['Stand bauen', 'Prospekte', 'Strom']) await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title });
    const strom = ((await as(ana).get(`/api/projects/${pid}/tasks`)).data.items as { id: string; title: string; version: number }[]).find((x) => x.title === 'Strom')!;
    await as(ana).patch(`/api/tasks/${strom.id}`, { opId: op(), expectedVersion: strom.version, patch: { completed: true } });
    await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Standmiete', planCents: 250000 });
    other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes Projekt' })).data.id;
    otherList = (await as(ana).get(`/api/projects/${other}/snapshot`)).data.lists[0].id;
    pageId = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Briefing' })).data.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gerd Gast', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gast = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Aufgabenliste: nur offene oder alle, mit Zählern', async () => {
    const open = (await as(ana).get(`/api/projects/${pid}/embeds/tasks/${listId}`)).data;
    expect(open).toMatchObject({ kind: 'tasks', open: 2, done: 1, more: 0 });
    expect(open.items.map((x: { title: string }) => x.title)).toEqual(['Stand bauen', 'Prospekte']);
    const all = (await as(ana).get(`/api/projects/${pid}/embeds/tasks/${listId}?filter=all`)).data;
    expect(all.items).toHaveLength(3);
  });

  it('ADR 0229: nur eine Spalte – Zähler und Einträge dieser Spalte; fremde Spalte zeigt wieder die ganze Liste', async () => {
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data as { statuses: { id: string; name: string; category: string; listId: string | null }[] };
    const columns = snap.statuses.filter((x) => x.listId === null);
    const first = columns.find((x) => x.category !== 'done')!;
    const second = columns.find((x) => x.category !== 'done' && x.id !== first.id)!;
    const tasks = (await as(ana).get(`/api/projects/${pid}/tasks`)).data.items as { id: string; title: string; version: number }[];
    const stand = tasks.find((x) => x.title === 'Stand bauen')!;
    expect((await as(ana).patch(`/api/tasks/${stand.id}`, { opId: op(), expectedVersion: stand.version, patch: { statusId: second.id } })).status).toBe(200);
    const only = (await as(ana).get(`/api/projects/${pid}/embeds/tasks/${listId}?status=${second.id}`)).data;
    expect(only).toMatchObject({ kind: 'tasks', status: second.name, open: 1, done: 0, more: 0 });
    expect(only.items.map((x: { title: string }) => x.title)).toEqual(['Stand bauen']);
    const fremd = (await as(ana).get(`/api/projects/${pid}/embeds/tasks/${listId}?status=${randomUUID()}`)).data;
    expect(fremd).toMatchObject({ status: null, open: 2 });
    // Export nennt die Spalte
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Tagesordnung' })).data.id;
    const { jsonToState } = await import('../src/modules/docs/richtext.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const json = { type: 'doc', content: [{ type: 'werftEmbed', attrs: { kind: 'tasks', ref: listId, filter: 'open', status: second.id } }] };
    await db.update(schema.docContent).set({ state: Buffer.from(jsonToState(json)) }).where(eq(schema.docContent.pageId, page));
    const md = await (await app.request(`/api/pages/${page}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(md).toContain(`Spalte „${second.name}“`);
    expect(md).toContain('Stand bauen');
    expect(md).not.toContain('Prospekte');
  });

  it('Rechte je Betrachter: Gast sieht Aufgaben, aber kein Budget; Insel: kein fremdes Projekt', async () => {
    expect((await as(ana).get(`/api/projects/${pid}/embeds/budget`)).data).toMatchObject({ kind: 'budget', planCents: 250000, lines: 1 });
    expect((await as(gast).get(`/api/projects/${pid}/embeds/budget`)).status).toBe(404);
    expect((await as(gast).get(`/api/projects/${pid}/embeds/tasks/${listId}`)).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${pid}/embeds/tasks/${otherList}`)).status).toBe(404);
  });

  it('Seite speichert nur Verweise; Export friert mit Stand und Quelle ein; HTML zeigt nur den Hinweis', async () => {
    const rt = await import('../src/modules/docs/richtext.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const json = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Stand der Dinge:' }] },
        { type: 'werftEmbed', attrs: { kind: 'tasks', ref: listId, filter: 'open' } },
        { type: 'werftEmbed', attrs: { kind: 'budget', ref: null, filter: 'open' } },
        { type: 'werftEmbed', attrs: { kind: 'evil', ref: 'x', filter: 'open' } },
      ],
    };
    const state = rt.jsonToState(json);
    const back = rt.stateToJson(state);
    expect(back.content!.filter((n) => n.type === 'werftEmbed')).toHaveLength(2);
    const html = rt.jsonToHtml(back);
    expect(html).toContain('data-werft-embed');
    expect(html).toContain('nur in Werft für Berechtigte sichtbar');
    expect(html).not.toContain('Standmiete');
    expect(html).not.toContain('Prospekte');
    await db.update(schema.docContent).set({ state: Buffer.from(state), html, text: rt.jsonToText(back) }).where(eq(schema.docContent.pageId, pageId));
    const md = await (await app.request(`/api/pages/${pageId}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(md).toMatch(/Aufgabenliste .* 2 offen, 1 erledigt \(Stand .*, Quelle: Werft\)/);
    expect(md).toContain('- [ ] Stand bauen');
    expect(md).toMatch(/Budget \(Stand .*\): Plan 2\.500,00\s€/);
    // Gast exportiert: Budget bleibt Hinweis, Aufgaben eingefroren
    const mdGast = await (await app.request(`/api/pages/${pageId}/export?format=md`, { headers: { cookie: gast.cookie } })).text();
    expect(mdGast).not.toContain('2.500');
    expect(mdGast).toContain('Eingebetteter Inhalt (Budget)');
  });
});
