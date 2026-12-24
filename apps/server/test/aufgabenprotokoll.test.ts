import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Aufgabenprotokoll', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, pid: string, tid: string, other: string, guest: string, hidden: string;
  const a = () => client(app, admin);
  const protocol = { kind: 'test', status: 'pending', expectation: 'Newsletter innerhalb von 24 Stunden', result: '' };
  const add = async (body: string, extra = {}) => { const r = await a().post('/api/tasks/' + tid + '/comments', { opId: op(), body, ...extra }); expect(r.status, JSON.stringify(r.data)).toBe(201); return r.data; };
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    other = (await inviteNewUser(app, admin, ws, 'anders@werft.test')).cookie;
    pid = (await a().post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Newsletter testen' })).data.id;
    tid = (await a().post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Newsletter' })).data.id;
    hidden = (await a().post('/api/projects/' + pid + '/tasks', { opId: op(), title: 'Intern' })).data.id;
    const invitation = await a().post('/api/projects/' + pid + '/guests', { opId: op(), email: 'gast@extern.test', access: 'comment', wholeProject: false, taskIds: [tid], areaIds: [] });
    expect(invitation.status).toBe(201);
    const accepted = await client(app).post('/api/invitations/' + invitation.data.acceptUrl.split('/').pop() + '/accept', { name: 'Gast', password: 'geheim-1234' });
    guest = cookieFrom(accepted.res);
  });
  it('erhält alte Kommentare und speichert Testschritte idempotent mit Versionsschutz', async () => {
    expect((await add('Alter Kommentar')).protocol).toBeNull();
    const input = { opId: op(), body: 'Profil aktualisiert, Newsletter aktiviert.', protocol };
    const first = await a().post('/api/tasks/' + tid + '/comments', input);
    expect(first.status).toBe(201); expect(first.data.protocol).toEqual(protocol);
    expect((await a().post('/api/tasks/' + tid + '/comments', input)).data.id).toBe(first.data.id);
    const update = { opId: op(), expectedVersion: 1, body: input.body, protocol: { ...protocol, status: 'failed', result: 'Keine E-Mail nach 48 Stunden' } };
    const changed = await a().patch('/api/comments/' + first.data.id, update);
    expect(changed.status).toBe(200); expect(changed.data.protocol.result).toContain('48 Stunden');
    expect((await a().patch('/api/comments/' + first.data.id, { ...update, opId: op() })).status).toBe(409);
    const legacy = await a().patch('/api/comments/' + first.data.id, { opId: op(), expectedVersion: 2, body: 'Ergänzt' });
    expect(legacy.data.protocol).toEqual(update.protocol);
  });
  it('durchsucht Erwartung und Ergebnis über alle Seiten und kombiniert Art, Autor und Status', async () => {
    const target = await add('Sonderfall', { protocol: { ...protocol, expectation: '100%_genau', result: 'Suchbegriff-Ziel', status: 'passed' } });
    for (let i = 0; i < 53; i++) await add('Neuer Kommentar ' + i);
    const url = '/api/tasks/' + tid + '/comments';
    expect((await a().get(url)).data.items.some((c: { id: string }) => c.id === target.id)).toBe(false);
    expect((await a().get(url + '?search=Suchbegriff-Ziel&kind=test&status=passed&author=' + target.authorId)).data.items.map((c: { id: string }) => c.id)).toEqual([target.id]);
    expect((await a().get(url + '?search=100%25_genau')).data.items).toHaveLength(1);
    expect((await a().get(url + '?kind=comment&status=passed')).data.items).toHaveLength(0);
    const page = (await a().get(url + '?kind=comment&limit=2')).data;
    expect(page.items).toHaveLength(2); expect(page.before).toBeTruthy();
    const next = (await a().get(url + '?kind=comment&limit=2&before=' + page.before)).data;
    expect(next.items.some((c: { id: string }) => page.items.some((p: { id: string }) => p.id === c.id))).toBe(false);
    for (const kind of ['insight', 'decision', 'update']) expect((await add('Eintrag ' + kind, { protocol: { kind, status: 'pending', expectation: '', result: '' } })).protocol.kind).toBe(kind);
    expect((await a().get(url + '?kind=unknown')).status).toBe(400);
    expect((await a().post(url, { opId: op(), body: 'x', protocol: { ...protocol, kind: 'decision' } })).status).toBe(400);
  });
  it('behält Aufgabenzugriff und Autorenschutz für Gäste und fremde Personen bei', async () => {
    const g = client(app, guest), url = '/api/tasks/' + tid + '/comments';
    expect((await g.get(url + '?kind=test&search=Newsletter')).status).toBe(200);
    expect((await g.get('/api/tasks/' + hidden + '/comments?search=Intern')).status).toBe(404);
    expect((await client(app, other).get(url + '?kind=test')).status).toBe(404);
    const created = await g.post(url, { opId: op(), body: 'Gast testet', protocol }); expect(created.status).toBe(201);
    expect((await a().patch('/api/comments/' + created.data.id, { opId: op(), expectedVersion: 1, body: 'Übernehmen', protocol })).status).toBe(403);
    expect((await g.patch('/api/comments/' + created.data.id, { opId: op(), expectedVersion: 1, body: 'Ergebnis', protocol: { ...protocol, result: 'Klappt', status: 'passed' } })).status).toBe(200);
  });
  it('speichert formatierte Prüffelder, leitet Suchtext ab und prüft Dokumente sowie Bildzugehörigkeit', async () => {
    const expectationDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Formatierte Erwartung', marks: [{ type: 'bold' }] }] }] };
    const resultDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Dokumentierte Beobachtung', marks: [{ type: 'italic' }] }] }] };
    const rich = { ...protocol, expectation: 'Veralteter Suchtext', result: '', expectationDoc, resultDoc };
    const c = await add('Formatierter Test', { protocol: rich });
    expect(c.protocol).toMatchObject({ expectation: 'Formatierte Erwartung', result: 'Dokumentierte Beobachtung', expectationDoc, resultDoc });
    expect((await a().get('/api/tasks/' + tid + '/comments?search=Dokumentierte')).data.items.map((x: { id: string }) => x.id)).toContain(c.id);
    const changed = await a().patch('/api/comments/' + c.id, { opId: op(), expectedVersion: c.version, body: c.body, protocol: { ...c.protocol, resultDoc: { type: 'doc', content: [{ type: 'paragraph' }] } } });
    expect(changed.status).toBe(200); expect(changed.data.protocol.result).toBe('');
    const url = '/api/tasks/' + tid + '/comments';
    for (const field of ['expectationDoc', 'resultDoc']) {
      const image = { type: 'doc', content: [{ type: 'image', attrs: { src: '/api/attachments/00000000-0000-4000-8000-000000000000?inline=1', alt: 'Fremdes Bild' } }] };
      expect((await a().post(url, { opId: op(), body: 'x', protocol: { ...protocol, [field]: image } })).status).toBe(422);
      expect((await a().patch('/api/comments/' + c.id, { opId: op(), expectedVersion: changed.data.version, body: 'x', protocol: { ...protocol, [field]: image } })).status).toBe(422);
      expect((await a().post(url, { opId: op(), body: 'x', protocol: { ...protocol, [field]: { type: 'script' } } })).status).toBe(400);
      const excessive = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(10001) }] }] };
      expect((await a().post(url, { opId: op(), body: 'x', protocol: { ...protocol, [field]: excessive } })).status).toBe(400);
    }
    expect((await a().post(url, { opId: op(), body: 'x', protocol: { kind: 'comment', expectation: '', result: '', status: 'pending', expectationDoc } })).status).toBe(400);
  });
});
