import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0230: Notizkommentare formatiert wie Aufgabenkommentare – Dokument gespeichert, Klartext daraus abgeleitet
 * (Erwähnungen als <@id> → Benachrichtigung), keine Bilder, ältere Kommentare ohne Dokument bleiben gültig.
 */
dbDescribe('Notizkommentare mit Format', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let page: string;
  const as = (u: User) => client(app, u.cookie);
  const doc = (...content: unknown[]) => ({ type: 'doc', content });
  const par = (...content: unknown[]) => ({ type: 'paragraph', content });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ältesten' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['docs'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Protokoll' })).data.id;
  });

  it('speichert das Dokument, leitet den Klartext ab und benachrichtigt Erwähnte', async () => {
    const id = randomUUID();
    const bodyDoc = doc(
      par({ type: 'text', text: 'Schlussworte', marks: [{ type: 'bold' }] }, { type: 'text', text: ' – bitte prüfen ' }, { type: 'mention', attrs: { id: ben.id } }),
      { type: 'bulletList', content: [{ type: 'listItem', content: [par({ type: 'text', text: 'Absatz 18' })] }] },
    );
    const r = await as(ana).post(`/api/pages/${page}/comments`, { opId: op(), id, body: 'egal', bodyDoc, quote: 'Absätze 18 & 19' });
    expect(r.status).toBe(201);
    expect(r.data.bodyDoc.content[0].content[0].marks[0].type).toBe('bold');
    expect(r.data.body).toContain(`<@${ben.id}>`);
    expect(r.data.body).toContain('Absatz 18');
    expect(r.data.body).not.toContain('egal');
    const inbox = (await as(ben).get('/api/notifications')).data.items as { kind: string; pageId?: string }[];
    expect(inbox.some((n) => n.kind === 'mention' && n.pageId === page)).toBe(true);
    // Bearbeiten: neues Dokument ersetzt Text und Format; reiner Text entfernt das Format
    const edited = await as(ana).patch(`/api/page-comments/${id}`, { opId: op(), expectedVersion: r.data.version, patch: { body: 'x', bodyDoc: doc(par({ type: 'text', text: 'Neu', marks: [{ type: 'italic' }] })) } });
    expect(edited.data).toMatchObject({ body: 'Neu' });
    expect(edited.data.bodyDoc.content[0].content[0].marks[0].type).toBe('italic');
    const plain = await as(ana).patch(`/api/page-comments/${id}`, { opId: op(), expectedVersion: edited.data.version, patch: { body: 'Nur Text' } });
    expect(plain.data).toMatchObject({ body: 'Nur Text', bodyDoc: null });
  });

  it('lehnt Bilder und leere Dokumente ab; Kommentare ohne Dokument bleiben gültig', async () => {
    const img = doc(par({ type: 'text', text: 'Bild' }), { type: 'image', attrs: { src: '/api/attachments/x?inline=1', alt: 'x' } });
    expect((await as(ana).post(`/api/pages/${page}/comments`, { opId: op(), id: randomUUID(), body: 'Bild', bodyDoc: img })).status).toBe(400);
    expect((await as(ana).post(`/api/pages/${page}/comments`, { opId: op(), id: randomUUID(), body: 'x', bodyDoc: doc(par()) })).status).toBe(422);
    const old = await as(ana).post(`/api/pages/${page}/comments`, { opId: op(), id: randomUUID(), body: 'Wie früher' });
    expect(old.status).toBe(201);
    expect(old.data).toMatchObject({ body: 'Wie früher', bodyDoc: null });
  });
});
