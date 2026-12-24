import { createHash, randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0273: KaBa project export → Werft. Contract tests P1–P5 (docs/product/kaba-import-vertrag.md): small board,
 * board with checklists/dependencies/completed cards, loss preview, broken packages and repetition without duplicates.
 */
const pdf = strToU8('%PDF-1.4\n%%EOF');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function kabaPackage(over: { exportId?: string; mutate?: (zip: Record<string, Uint8Array>) => void; badPath?: boolean } = {}) {
  const c = { idee: 'c-1', plan: 'c-2', fertig: 'c-3' };
  const board = {
    board: { id: 'b-1', title: 'Sommerfest', descriptionHtml: null },
    columns: [
      { id: 'col-a', name: 'Ideen', meaning: 'open' },
      { id: 'col-b', name: 'In Arbeit', meaning: 'active' },
      { id: 'col-c', name: 'Geschafft', meaning: 'active' },
    ],
    labels: [{ id: 'l-1', name: 'Technik', color: 'purple' }],
    people: [
      { key: 'p1', name: 'Ben Beispiel', email: 'ben@werft.test' },
      { key: 'p2', name: 'Klara Extern', email: 'klara@kaba.test' },
    ],
    cards: [
      {
        id: c.idee, columnId: 'col-a', title: 'Bühne buchen',
        descriptionHtml: '<h1>Bühne</h1><p>Mit <strong>Strom</strong> und <a href="https://example.org">Plan</a>.</p><script>alert(1)</script>',
        startDate: '2027-05-01', dueDate: '2027-05-20', priority: 3, completedAt: null, blockedReason: 'Wartet auf Stadt',
        labelIds: ['l-1'], ownerKey: 'p1', memberKeys: ['p1', 'p2'],
        checklist: [{ text: 'Angebot einholen', done: true }, { text: 'Vertrag', done: false }],
        dependsOn: [], relations: [{ cardId: c.plan, kind: 'related' }],
        comments: [{ authorKey: 'p2', createdAt: '2026-11-03T10:00:00.000Z', format: 'text', body: 'Ich frage beim Stadtwerk.' }],
        fileIds: ['f-1'],
      },
      {
        id: c.plan, columnId: 'col-b', title: 'Plakate drucken', descriptionHtml: null, startDate: null, dueDate: null, priority: 0,
        completedAt: null, blockedReason: null, labelIds: [], ownerKey: null, memberKeys: [], checklist: [],
        dependsOn: [c.idee], relations: [], comments: [], fileIds: [],
      },
      {
        id: c.fertig, columnId: 'col-c', title: 'Termin festlegen', descriptionHtml: '<p>erledigt</p>', startDate: null, dueDate: null, priority: 0,
        completedAt: '2026-10-01T08:00:00.000Z', blockedReason: null, labelIds: [], ownerKey: null, memberKeys: [], checklist: [],
        // a cycle in the source must not break the import
        dependsOn: [c.plan], relations: [], comments: [], fileIds: [],
      },
    ],
  };
  board.cards[1]!.dependsOn = [c.idee, c.fertig];
  const manifest = {
    format: 'kaba-project-export', schemaVersion: 1, exportId: over.exportId ?? randomUUID(),
    source: { app: 'kaba', version: '0.104.0', boardId: 'b-1', exportedAt: '2026-12-05T12:00:00.000Z' },
    counts: { columns: 3, cards: 3, archivedCards: 2 }, excluded: ['rules', 'forms', 'approvals'],
    files: [{ id: 'f-1', cardId: c.idee, name: 'Angebot.pdf', sha256: sha(pdf), bytes: pdf.byteLength, mime: 'application/pdf' }],
  };
  const zip: Record<string, Uint8Array> = { 'manifest.json': strToU8(JSON.stringify(manifest)), 'board.json': strToU8(JSON.stringify(board)), [`files/${sha(pdf)}`]: pdf };
  if (over.badPath) zip['../evil.txt'] = strToU8('x');
  over.mutate?.(zip);
  return { body: zipSync(zip, { level: 0 }), exportId: manifest.exportId };
}

dbDescribe('KaBa-Import (ADR 0273)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const send = async (u: User, body: Uint8Array, qs: string, p = pid) => {
    const r = await app.request(`/api/projects/${p}/tasks/import/kaba?${qs}`, {
      method: 'POST',
      headers: { cookie: u.cookie, origin: 'http://localhost:3999', 'content-type': 'application/zip', 'x-werft-upload': '1' },
      body: body as BodyInit,
    });
    return { status: r.status, data: (await r.json()) as Record<string, unknown> & { message?: string } };
  };
  const options = (o: Record<string, unknown> = {}) => `options=${encodeURIComponent(JSON.stringify({ opId: op(), useSourceColumns: true, memberMap: { p1: ben.id, p2: null }, confirmed: true, ...o }))}`;
  const rows = async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const tasks = await db.select().from(schema.task).where(eq(schema.task.projectId, pid));
    return { db, schema, eq, tasks };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Gast', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
  });

  it('P3: Vorschau nennt Mengen, Spalten, Personen mit Vorschlag und Verluste – ohne zu schreiben', async () => {
    const { body } = kabaPackage();
    const r = await send(ana, body, 'preview=1');
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ board: { title: 'Sommerfest' }, counts: { cards: 3, checklistItems: 2, comments: 1, files: 1, dependencies: 3, relations: 1, archivedCards: 2 }, alreadyImported: null });
    const people = r.data.people as { key: string; suggestedUserId: string | null }[];
    expect(people.find((p) => p.key === 'p1')!.suggestedUserId).toBe(ben.id);
    expect(people.find((p) => p.key === 'p2')!.suggestedUserId).toBeNull();
    expect(r.data.excluded).toEqual(expect.arrayContaining(['rules', 'forms', 'approvals', 'owner-as-assignee', 'completed-at', 'comment-authors']));
    expect((await rows()).tasks).toHaveLength(0);
  });

  it('P4: kaputte Pakete brechen ab, ohne etwas anzulegen', async () => {
    const wrongSum = kabaPackage({ mutate: (z) => (z[`files/${sha(pdf)}`] = strToU8('manipuliert')) });
    expect((await send(ana, wrongSum.body, options())).status).toBe(422);
    const missing = kabaPackage({ mutate: (z) => delete z[`files/${sha(pdf)}`] });
    expect((await send(ana, missing.body, options())).data.message).toMatch(/fehlt/);
    expect((await send(ana, kabaPackage({ badPath: true }).body, 'preview=1')).status).toBe(422);
    const newer = kabaPackage({ mutate: (z) => (z['manifest.json'] = strToU8(JSON.stringify({ ...JSON.parse(Buffer.from(z['manifest.json']!).toString()), schemaVersion: 2 }))) });
    expect((await send(ana, newer.body, 'preview=1')).data.message).toMatch(/neueren/);
    expect((await send(ana, strToU8('kein zip'), 'preview=1')).status).toBe(422);
    expect((await send(ana, kabaPackage().body, options({ confirmed: false }))).status).toBe(422);
    expect((await send(gast, kabaPackage().body, 'preview=1')).status).toBe(403);
    expect((await rows()).tasks).toHaveLength(0);
  });

  it('P1/P2: importiert Spalten, Labels, Karten mit Beschreibung, Checklisten, Kommentaren, Abhängigkeiten, Verweisen und Dateien', async () => {
    const pkg = kabaPackage();
    const r = await send(ana, pkg.body, options());
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data).toMatchObject({ tasks: 3, labels: 1, comments: 1, files: 1, relations: 1, dependencies: 2, skippedDependencies: 1 });
    const { db, schema, eq, tasks } = await rows();
    const byTitle = (t: string) => tasks.find((x) => x.title === t)!;
    const buehne = byTitle('Bühne buchen');
    expect(buehne.priority).toBe(2); // KaBa „Hoch“ (3) → Werft „Hoch“ (2)
    expect(buehne.dueDate).toBe('2027-05-20');
    expect(buehne.startDate).toBe('2027-05-01');
    const doc = JSON.stringify(buehne.descriptionDoc);
    expect(doc).toContain('"heading"');
    expect(doc).toContain('https://example.org');
    expect(doc).not.toContain('alert');
    expect(doc).toContain('Blockiert (aus KaBa): Wartet auf Stadt');
    expect(doc).toContain('Zuständig laut Import: Klara Extern');
    expect(buehne.description).toContain('Strom');
    const assignees = await db.select().from(schema.taskAssignee).where(eq(schema.taskAssignee.taskId, buehne.id));
    expect(assignees.map((a) => a.userId)).toEqual([ben.id]);
    const statuses = await db.select().from(schema.taskStatus).where(eq(schema.taskStatus.projectId, pid));
    expect(statuses.map((s) => s.name)).toEqual(expect.arrayContaining(['Ideen', 'In Arbeit', 'Geschafft']));
    expect(byTitle('Termin festlegen').completedAt).not.toBeNull();
    const labels = await db.select().from(schema.label).where(eq(schema.label.projectId, pid));
    expect(labels.map((l) => [l.name, l.color])).toEqual([['Technik', 'violet']]);
    const items = await db.select().from(schema.checklistItem).where(eq(schema.checklistItem.taskId, buehne.id));
    expect(items.map((i) => [i.text, i.done]).sort()).toEqual([['Angebot einholen', true], ['Vertrag', false]]);
    const comments = await db.select().from(schema.comment).where(eq(schema.comment.taskId, buehne.id));
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain('Klara Extern · 03.11.2026 (aus KaBa)');
    expect(comments[0]!.body).toContain('Stadtwerk');
    const deps = await db.select().from(schema.taskDependency).where(eq(schema.taskDependency.projectId, pid));
    expect(deps).toHaveLength(2);
    const files = await db.select().from(schema.attachment).where(eq(schema.attachment.taskId, buehne.id));
    expect(files.map((f) => [f.name, f.sha256, f.size])).toEqual([['Angebot.pdf', sha(pdf), pdf.byteLength]]);
    const dl = await app.request(`/api/attachments/${files[0]!.id}`, { headers: { cookie: ana.cookie } });
    expect(sha(new Uint8Array(await dl.arrayBuffer()))).toBe(sha(pdf));
    const links = await db.select().from(schema.contentLink).where(eq(schema.contentLink.projectId, pid));
    expect(links).toHaveLength(1);
    // imports send no notifications (ADR 0273)
    const hints = await db.select().from(schema.notification).where(eq(schema.notification.userId, ben.id));
    expect(hints).toHaveLength(0);

    // P5: the same export again – refused, no duplicates; preview says so
    const again = await send(ana, pkg.body, options());
    expect(again.status).toBe(422);
    expect(again.data.message).toMatch(/schon/);
    expect((await send(ana, pkg.body, 'preview=1')).data.alreadyImported).not.toBeNull();
    expect((await rows()).tasks).toHaveLength(3);
  });

  it('Wiederholung derselben Anfrage (opId) liefert dasselbe Ergebnis ohne Duplikate', async () => {
    const other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Zweites' })).data.id as string;
    const pkg = kabaPackage();
    const qs = options({ memberMap: {} });
    const one = await send(ana, pkg.body, qs, other);
    const two = await send(ana, pkg.body, qs, other);
    expect(one.status).toBe(201);
    expect(two.data).toEqual(one.data);
    const { db, schema, eq } = await rows();
    expect(await db.select().from(schema.task).where(eq(schema.task.projectId, other))).toHaveLength(3);
    expect(await db.select().from(schema.attachment).where(eq(schema.attachment.projectId, other))).toHaveLength(1);
  });
});
