import { unzipSync } from 'fflate';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * ADR 0363: external storage. A local stand-in plays OpenCloud (LibreGraph + WebDAV), an OpenID provider and Microsoft
 * Graph with its sign-in. The service is marked „in the own network“, so its local address is allowed.
 */
const jwt = (claims: Record<string, unknown>) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;

const state = {
  etag: 'e1',
  content: 'Hallo Werft',
  revoked: new Set<string>(),
  issued: 0,
  library: false,
  denied: false,
  lastAuthorize: '' as string,
};
const users: Record<string, string> = { ada: 'token-ada', bob: 'token-bob' };
function basicUser(req: IncomingMessage): string | null {
  const h = req.headers.authorization ?? '';
  if (!h.startsWith('Basic ')) return null;
  const [u, p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return u && users[u] === p ? u : null;
}
function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization ?? '';
  return h.startsWith('Bearer ') && !state.revoked.has(h.slice(7)) ? h.slice(7) : null;
}
const entry = (href: string, p: { folder?: boolean; size?: number; type?: string; etag?: string; id?: string }) =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${p.folder ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${p.size}</d:getcontentlength><d:getcontenttype>${p.type}</d:getcontenttype><d:getetag>"${p.etag}"</d:getetag>`}<d:getlastmodified>Sun, 13 Dec 2026 10:00:00 GMT</d:getlastmodified>${p.id ? `<oc:fileid>${p.id}</oc:fileid>` : ''}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
const multi = (body: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${body}</d:multistatus>`;

function sendContent(req: IncomingMessage, res: ServerResponse) {
  const buf = Buffer.from(state.content);
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  if (m) {
    const start = Number(m[1]),
      end = m[2] ? Number(m[2]) : buf.length - 1;
    res.writeHead(206, { 'content-type': 'application/pdf', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${buf.length}`, 'accept-ranges': 'bytes' });
    return res.end(buf.subarray(start, end + 1));
  }
  res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(buf.length), 'accept-ranges': 'bytes' });
  res.end(buf);
}

function handle(req: IncomingMessage, res: ServerResponse, base: string) {
  const url = new URL(req.url ?? '/', base);
  const p = decodeURIComponent(url.pathname);
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  // OpenID provider / Microsoft sign-in
  if (p === '/.well-known/openid-configuration') return json(200, { authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token` });
  if (p === '/token' || /^\/login\/[^/]+\/oauth2\/v2\.0\/token$/.test(p)) {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const f = new URLSearchParams(raw);
      if (f.get('grant_type') === 'authorization_code' && f.get('code') === 'good' && f.get('code_verifier')) {
        state.issued++;
        return json(200, { access_token: `at${state.issued}`, refresh_token: 'rt1', expires_in: 3600, id_token: jwt({ iss: base, sub: 'u-1', tid: 't-1', oid: 'o-1', preferred_username: 'ada@contoso.test' }) });
      }
      if (f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === 'rt1') {
        state.issued++;
        return json(200, { access_token: `at${state.issued}`, expires_in: 3600 });
      }
      json(400, { error: 'invalid_grant' });
    });
    return;
  }
  if (p.startsWith('/remote.php/dav/files/ada') && basicUser(req) === 'ada') {
    res.writeHead(207, { 'content-type': 'application/xml' });
    return res.end(multi(entry(p, { size: 3456, type: 'application/pdf', etag: 'current', id: '874' })));
  }
  // Graph
  if (p.startsWith('/v1.0/')) {
    if (!bearer(req)) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
    if (p === '/v1.0/me/drive') return json(200, { id: 'd1' });
    if (p === '/v1.0/me/followedSites' && state.library) return json(200, { value: [{ id: 's1', displayName: 'Review' }] });
    if (p === '/v1.0/sites/s1/drives') return json(200, { value: [{ id: 'library', name: 'Documents' }] });
    if (p === '/v1.0/drives/library/items/i1') {
      if (state.denied) return json(403, { error: { code: 'accessDenied' } });
      return json(200, { id: 'i1', name: 'Restricted.docx', parentReference: { driveId: 'library' }, webUrl: 'https://contoso.sharepoint.com/sites/review/item' });
    }
    if (p === '/v1.0/drives/library/items/mismatch') return json(200, { id: 'mismatch', parentReference: { driveId: 'd1' } });
    if (p === '/v1.0/me/followedSites') return json(403, { error: { code: 'accessDenied' } });
    if (p === '/v1.0/drives/d1/root/children') return json(200, { value: [{ id: 'i1', name: 'Plan.pdf', size: 11, file: { mimeType: 'application/pdf' }, lastModifiedDateTime: '2026-12-13T10:00:00Z', parentReference: { driveId: 'd1' } }, { id: 'f1', name: 'Ablage', folder: {}, parentReference: { driveId: 'd1' } }] });
    if (p === '/v1.0/drives/d1/items/i1') return json(200, { id: 'i1', name: 'Plan.pdf', size: 11, file: { mimeType: 'application/pdf' }, webUrl: 'https://contoso-my.sharepoint.com/plan', eTag: '"g1"', lastModifiedDateTime: '2026-12-13T10:00:00Z' });
    if (p === '/v1.0/drives/d1/items/i1/content') {
      res.writeHead(302, { location: `${base}/download/i1` });
      return res.end();
    }
    return json(404, {});
  }
  if (p === '/download/i1') return sendContent(req, res);
  // OpenCloud LibreGraph
  const who = basicUser(req);
  if (!who) {
    res.writeHead(401);
    return res.end();
  }
  if (p === '/graph/v1.0/me/drives')
    return json(200, { value: [{ id: 'sp1', name: who, driveType: 'personal' }, { id: 'sp2', name: 'Projekte', driveType: 'project' }, { id: 'virt', name: 'Shares', driveType: 'virtual' }, { id: 'm1', name: 'x', driveType: 'mountpoint' }] });
  // WebDAV
  if (req.method === 'PROPFIND') {
    res.writeHead(207, { 'content-type': 'application/xml' });
    if (p === '/dav/spaces/sp1/' || p === '/dav/spaces/sp1')
      return res.end(multi(entry('/dav/spaces/sp1/', { folder: true }) + entry('/dav/spaces/sp1/Angebot%20Mai.pdf', { size: Buffer.byteLength(state.content), type: 'application/pdf', etag: state.etag, id: 'st$sp1!n1' }) + entry('/dav/spaces/sp1/Ordner/', { folder: true, id: 'st$sp1!n2' })));
    if (p === '/dav/spaces/sp1/Angebot Mai.pdf') {
      if (who === 'bob') {
        res.writeHead(404);
        return res.end();
      }
      return res.end(multi(entry('/dav/spaces/sp1/Angebot%20Mai.pdf', { size: Buffer.byteLength(state.content), type: 'application/pdf', etag: state.etag, id: 'st$sp1!n1' })));
    }
    if (p === '/dav/spaces/st$sp1!n1') return res.end(multi(entry('/dav/spaces/st$sp1!n1', { size: Buffer.byteLength(state.content), type: 'application/pdf', etag: state.etag, id: 'st$sp1!n1' })));
    if (p === '/dav/spaces/sp1/Ordner/' || p === '/dav/spaces/sp1/Ordner') return res.end(multi(entry('/dav/spaces/sp1/Ordner/', { folder: true })));
    return res.end(multi(''));
  }
  if (req.method === 'GET' && (p === '/dav/spaces/sp1/Angebot Mai.pdf' || p === '/dav/spaces/st$sp1!n1')) {
    if (who === 'bob' && !p.includes('!')) {
      res.writeHead(404);
      return res.end();
    }
    return sendContent(req, res);
  }
  res.writeHead(404);
  res.end();
}

dbDescribe('External storage (ADR 0363)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let server: Server;
  let base = '';
  let admin: string, ws: string, pid: string;
  let ada: { cookie: string; id: string }, bob: { cookie: string; id: string }, stranger: { cookie: string; id: string };
  let oc = ''; // OpenCloud service id
  const c = (cookie: string) => client(app, cookie);
  const ocInput = (extra: Record<string, unknown> = {}) => ({ opId: op(), kind: 'opencloud', name: 'OpenCloud', enabled: true, config: { baseUrl: base, signIn: 'password', internal: true, ...extra }, workspaceIds: null });

  beforeAll(async () => {
    server = createServer((req, res) => handle(req, res, base));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    admin = s.cookie;
    ws = s.workspaceId;
    ada = await inviteNewUser(app, admin, ws, 'ada@werft.test');
    bob = await inviteNewUser(app, admin, ws, 'bob@werft.test');
    stranger = await inviteNewUser(app, admin, ws, 'fremd@werft.test');
    pid = (await c(ada.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Angebote' })).data.id;
    expect((await c(ada.cookie).post(`/api/projects/${pid}/members`, { opId: op(), userId: bob.id, role: 'member' })).status).toBeLessThan(300);
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('only instance admins set up services; the secret never comes back', async () => {
    expect((await c(ada.cookie).get('/api/admin/drives')).status).toBe(403);
    const bad = await c(admin).post('/api/admin/drives', { ...ocInput(), config: { signIn: 'password' } });
    expect(bad.status).toBe(400);
    const r = await c(admin).post('/api/admin/drives', { ...ocInput(), clientSecret: 'very-secret' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ kind: 'opencloud', hasSecret: true, accounts: 0 });
    expect(JSON.stringify(r.data)).not.toContain('very-secret');
    oc = r.data.id;
    // the kind cannot change
    expect((await c(admin).put(`/api/admin/drives/${oc}`, { ...ocInput(), kind: 'webdav', expectedVersion: 1 })).status).toBe(422);
    const keep = await c(admin).put(`/api/admin/drives/${oc}`, { ...ocInput(), expectedVersion: 1 });
    expect(keep.data).toMatchObject({ hasSecret: true, version: 2 });
  });

  it('a person connects with user name and app token – a wrong token is refused before saving', async () => {
    const mine = (await c(ada.cookie).get('/api/me/drives')).data;
    expect(mine.services.map((s: { id: string }) => s.id)).toContain(oc);
    expect((await c(ada.cookie).post(`/api/me/drives/${oc}/password`, { opId: op(), username: 'ada', password: 'falsch' })).status).toBe(409);
    const r = await c(ada.cookie).post(`/api/me/drives/${oc}/password`, { opId: op(), username: 'ada', password: 'token-ada' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ personal: true, account: 'ada', state: 'ok' });
    expect(JSON.stringify(r.data)).not.toContain('token-ada');
    // connecting again updates the same connection
    await c(ada.cookie).post(`/api/me/drives/${oc}/password`, { opId: op(), username: 'ada', password: 'token-ada' });
    expect((await c(ada.cookie).get('/api/me/drives')).data.accounts).toHaveLength(1);
  });

  let adaAccount = '';
  let linked = '';
  it('browse spaces and folders; link a file (default) – it carries the service, not the account', async () => {
    const pd = (await c(ada.cookie).get(`/api/projects/${pid}/drives`)).data;
    expect(pd.allowed).toBe(true);
    adaAccount = pd.accounts[0].id;
    const roots = (await c(ada.cookie).get(`/api/projects/${pid}/drives/${adaAccount}/roots`)).data.items;
    expect(roots.map((r: { id: string; kind: string }) => [r.id, r.kind])).toEqual([['sp1', 'personal'], ['virt', 'shared'], ['sp2', 'project']]);
    const items = (await c(ada.cookie).get(`/api/projects/${pid}/drives/${adaAccount}/items?root=sp1`)).data.items;
    expect(items.map((i: { name: string; folder: boolean }) => [i.name, i.folder])).toEqual([['Ordner', true], ['Angebot Mai.pdf', false]]);
    expect((await c(ada.cookie).get(`/api/projects/${pid}/drives/${adaAccount}/items?root=sp1&folder=/../x`)).status).toBe(400);
    expect((await c(stranger.cookie).get(`/api/projects/${pid}/drives`)).status).toBe(404);
    expect((await c(bob.cookie).get(`/api/projects/${pid}/drives/${adaAccount}/roots`)).status).toBe(404);
    const r = await c(ada.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), folderId: null, accountId: adaAccount, root: 'sp1', item: '/Angebot Mai.pdf', mode: 'link' });
    expect(r.status).toBe(201);
    expect(r.data.file).toMatchObject({ name: 'Angebot Mai.pdf', link: `${base}/f/st%24sp1!n1`, size: 11, remote: { serviceId: oc, kind: 'opencloud', mode: 'personal', mime: 'application/pdf' } });
    linked = r.data.file.id;
    expect((await c(ada.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), folderId: null, accountId: adaAccount, root: 'sp1', item: '/Ordner', mode: 'link' })).status).toBe(422);
  });

  it('opening goes through the own account, with byte ranges; changes at the service are noticed', async () => {
    const dl = await app.request(`/api/files/${linked}/download?inline=1`, { headers: { cookie: ada.cookie } });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-type')).toBe('application/pdf');
    expect(await dl.text()).toBe('Hallo Werft');
    const part = await app.request(`/api/files/${linked}/remote/content`, { headers: { cookie: ada.cookie, range: 'bytes=0-4' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('Hallo');
    expect((await c(ada.cookie).get(`/api/files/${linked}/remote`)).data).toMatchObject({ state: 'ok', changed: false });
    state.etag = 'e2';
    expect((await c(ada.cookie).get(`/api/files/${linked}/remote`)).data).toMatchObject({ state: 'ok', changed: true });
    // the shortcut stays available
    const sc = await app.request(`/api/files/${linked}/download?shortcut=1`, { headers: { cookie: ada.cookie } });
    expect(await sc.text()).toContain(`URL=${base}/f/`);
  });

  it('keeps new Nextcloud shortcuts project-local and checks the viewer before revealing the original', async () => {
    const service = await c(admin).post('/api/admin/drives', { ...ocInput(), kind: 'nextcloud', name: 'Cloud' });
    expect(service.status).toBe(201);
    const account = await c(ada.cookie).post(`/api/me/drives/${service.data.id}/password`, { opId: op(), username: 'ada', password: 'token-ada' });
    expect(account.status).toBe(201);
    const input = { opId: op(), folderId: null, accountId: account.data.id, root: 'dav', item: '/Confidential.pdf', mode: 'link' };
    const link = () => c(ada.cookie).post(`/api/projects/${pid}/files/external`, input);
    const result = await link();
    expect(result.status).toBe(201);
    const file = result.data.file;
    expect((await link()).data.file.id).toBe(file.id);
    expect(file).toMatchObject({ size: 0, remote: { size: null, modifiedAt: null, mime: 'application/octet-stream' } });
    expect(file.link).toBe(`http://localhost:3999/p/${pid}/dateien?datei=${file.id}`);
    expect(JSON.stringify(file)).not.toContain('Confidential');
    const url = `/api/files/${file.id}`;
    const shortcut = await app.request(url + '/download?shortcut=1', { headers: { cookie: bob.cookie } });
    expect(await shortcut.text()).toContain('URL=' + file.link);
    const taskInput = { opId: op(), title: 'Review document' };
    const createTask = () => c(ada.cookie).post(`/api/projects/${pid}/tasks`, taskInput);
    const taskId = (await createTask()).data.id;
    expect((await createTask()).data.id).toBe(taskId);
    for (let i = 0; i < 2; i++) {
      const updated = await c(ada.cookie).put(url + '/links', { opId: op(), taskId, on: true });
      expect(updated.data.taskIds).toEqual([taskId]);
    }
    const attachments = (await c(bob.cookie).get(`/api/tasks/${taskId}/files`)).data.items;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ id: file.id, link: file.link, name: file.name, size: 0 });
    expect(JSON.stringify(attachments)).not.toContain('Confidential');
    const denied = await c(bob.cookie).get(url + '/remote');
    expect(denied.data).toEqual({ state: 'no_account', serviceId: service.data.id, canCopy: false });
    expect((await c(ada.cookie).get(url + '/remote')).data).toMatchObject({ state: 'ok', name: 'Confidential.pdf', webUrl: base + '/f/874', size: 3456 });

    // Recreate a pre-upgrade shortcut with the actual provider URL in its stored bytes.
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [current] = await db.select().from(schema.fileVersion).where(eq(schema.fileVersion.fileId, file.id));
    expect(current?.remote).toBeTruthy();
    const legacy = (await c(ada.cookie).post(`/api/projects/${pid}/files/link`, {
      opId: op(), title: 'Confidential', url: 'https://cloud.example/f/874', folderId: null,
    })).data.file;
    await db.update(schema.fileVersion).set({ remote: current!.remote }).where(eq(schema.fileVersion.fileId, legacy.id));
    const path = '/api/files/' + legacy.id;
    const target = `http://localhost:3999/p/${pid}/dateien?datei=${legacy.id}`;
    const linked = await c(ada.cookie).put(path + '/links', { opId: op(), taskId, on: true });
    expect(linked.data.link).toBe(target);
    expect(linked.data.name).not.toContain('Confidential');
    const history = (await c(bob.cookie).get(path + '/versions')).data.items;
    expect(history[0]).toMatchObject({ link: target, size: 0 });
    const headers = { cookie: bob.cookie };
    for (const query of ['shortcut=1', 'version=' + history[0].id]) {
      const response = await app.request(path + '/download?' + query, { headers });
      expect(response.headers.get('content-disposition')).not.toContain('Confidential');
      expect(await response.text()).toBe(`[InternetShortcut]\r\nURL=${target}\r\n`);
    }
    const archive = await app.request(`/api/projects/${pid}/files/zip?ids=${legacy.id}`, { headers });
    const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
    expect(Object.keys(entries)).toEqual([linked.data.name + '.url']);
    expect(Buffer.from(Object.values(entries)[0]!).toString()).toContain('URL=' + target);

    const snap = (await c(ada.cookie).get(`/api/projects/${pid}/snapshot`)).data;
    const enabled = await c(ada.cookie).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: snap.project.version, patch: { tools: ['files'] } });
    expect(enabled.status).toBe(200);
    const newTask = { opId: op(), title: 'Review final version' };
    const create = () => c(ada.cookie).post(path + '/task', newTask);
    const created = await create();
    expect(created.status).toBe(201);
    expect(created.data.title).toBe(newTask.title);
    expect(JSON.stringify(created.data)).not.toContain('Confidential');
    expect((await create()).data.id).toBe(created.data.id);
    const refs = await c(bob.cookie).get(`/api/tasks/${created.data.id}/files`);
    expect(refs.data.items.map((f: { id: string }) => f.id)).toEqual([legacy.id]);
    for (const route of ['/api/search?', '/api/search/full?project=' + pid + '&', '/api/search/full?mode=activities&project=' + pid + '&', '/api/projects/' + pid + '/files/query?scope=project&']) {
      const hidden = await c(bob.cookie).get(route + 'q=Confidential');
      expect(hidden.status).toBe(200);
      expect(JSON.stringify(hidden.data)).not.toContain(legacy.id);
      const visible = await c(bob.cookie).get(route + 'q=Nextcloud');
      expect(visible.status).toBe(200);
      expect(JSON.stringify(visible.data), route).toContain(legacy.id);
      expect(JSON.stringify(visible.data)).not.toContain('Confidential');
    }
    const activity = await c(bob.cookie).get(`/api/projects/${pid}/activity`);
    expect(activity.status).toBe(200);
    expect(JSON.stringify(activity.data)).toContain(linked.data.name);
    expect(JSON.stringify(activity.data)).not.toContain('Confidential');
    const exported = await c(ada.cookie).get(`/api/projects/${pid}/export.json`);
    expect(exported.status).toBe(200);
    expect(exported.data.files).toContainEqual(expect.objectContaining({ id: legacy.id, name: linked.data.name }));
    expect(JSON.stringify(exported.data.files)).not.toContain('Confidential');
    const preview = await c(ada.cookie).get(`/api/projects/${pid}/duplicate-info`);
    expect(preview.data.counts.omittedCloudLinks).toBeGreaterThanOrEqual(2);
    const copy = await c(ada.cookie).post(`/api/projects/${pid}/duplicate`, {
      opId: op(), name: 'Cloud review copy', include: { files: true },
    });
    expect(copy.data.id).toBeTruthy();
    const copied = (await c(ada.cookie).get(`/api/projects/${copy.data.id}/export.json`)).data.files;
    expect(copied).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Angebot Mai.pdf' })]));
    expect(JSON.stringify(copied)).not.toContain('Confidential');
    expect(JSON.stringify(copied)).not.toContain('Nextcloud ·');
    expect(preview.data.counts.files).toBe(copied.length);
    await c(ada.cookie).del(path, { opId: op() });
    const { purgeTrash } = await import('../src/modules/files/service.js');
    expect(await purgeTrash(0)).toBe(1);
    const after = await c(bob.cookie).get(`/api/projects/${pid}/activity`);
    expect(after.status).toBe(200);
    expect(after.data.items).toContainEqual(expect.objectContaining({
      entityId: legacy.id, meta: { action: 'file-added', name: '—' },
    }));
    expect(JSON.stringify(after.data)).not.toContain('Confidential');
    const historyHits = await c(bob.cookie).get('/api/search/full?mode=activities&project=' + pid + '&q=Confidential');
    expect(historyHits.status).toBe(200);
    expect(JSON.stringify(historyHits.data)).not.toContain(legacy.id);
  });

  it('someone without an own account is asked to connect – Werft never uses another person’s account', async () => {
    expect((await c(bob.cookie).get(`/api/files/${linked}/remote`)).data).toMatchObject({ state: 'no_account' });
    expect((await app.request(`/api/files/${linked}/remote/content`, { headers: { cookie: bob.cookie } })).status).toBe(409);
    // with an own account: the path is not visible for Bob, the file id is (shared with him)
    expect((await c(bob.cookie).post(`/api/me/drives/${oc}/password`, { opId: op(), username: 'bob', password: 'token-bob' })).status).toBe(201);
    const dl = await app.request(`/api/files/${linked}/remote/content`, { headers: { cookie: bob.cookie } });
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe('Hallo Werft');
  });

  it('copying needs the service setting; the copy is an ordinary file', async () => {
    const body = { folderId: null, accountId: adaAccount, root: 'sp1', item: '/Angebot Mai.pdf', mode: 'copy' };
    expect((await c(ada.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), ...body })).status).toBe(403);
    await c(admin).put(`/api/admin/drives/${oc}`, { ...ocInput({ allowCopy: true }), expectedVersion: 2 });
    const r = await c(ada.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), ...body });
    expect(r.status).toBe(201);
    expect(r.data.file.remote ?? null).toBeNull();
    expect(r.data.file.name).toBe('Angebot Mai (2).pdf');
    const dl = await app.request(`/api/files/${r.data.file.id}/download`, { headers: { cookie: ada.cookie } });
    expect(await dl.text()).toBe('Hallo Werft');
    const cp = await c(ada.cookie).post(`/api/files/${linked}/remote/copy`, { opId: op() });
    expect(cp.status).toBe(201);
    expect(cp.data.file.remote ?? null).toBeNull();
  });

  it('service account: the team links through it, Werft rights decide who opens it', async () => {
    expect((await c(ada.cookie).post(`/api/admin/drives/${oc}/accounts`, { opId: op(), label: 'Team', method: 'password', username: 'bob', password: 'token-bob', roots: [], workspaceIds: null })).status).toBe(403);
    expect((await c(admin).post(`/api/admin/drives/${oc}/accounts`, { opId: op(), label: 'Team', method: 'password', username: 'bob', password: 'falsch', roots: [], workspaceIds: null })).status).toBe(409);
    const sa = await c(admin).post(`/api/admin/drives/${oc}/accounts`, { opId: op(), label: 'Team', method: 'password', username: 'ada', password: 'token-ada', roots: [], workspaceIds: [ws] });
    expect(sa.status).toBe(201);
    expect(sa.data).toMatchObject({ personal: false, label: 'Team' });
    const pd = (await c(bob.cookie).get(`/api/projects/${pid}/drives`)).data;
    const team = pd.accounts.find((a: { personal: boolean }) => !a.personal);
    expect(team.id).toBe(sa.data.id);
    const r = await c(bob.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), folderId: null, accountId: team.id, root: 'sp1', item: '/Angebot Mai.pdf', mode: 'link' });
    expect(r.status).toBe(201);
    expect(r.data.file.remote.mode).toBe('service');
    // Ada removes her own connection – the service account still opens the team link
    expect((await c(ada.cookie).post(`/api/me/drives/accounts/${adaAccount}/remove`, {})).status).toBe(200);
    const dl = await app.request(`/api/files/${r.data.file.id}/remote/content`, { headers: { cookie: ada.cookie } });
    expect(await dl.text()).toBe('Hallo Werft');
    expect((await c(ada.cookie).get(`/api/files/${linked}/remote`)).data.state).toBe('no_account');
    // ZIP holds the shortcut
    const zip = await app.request(`/api/projects/${pid}/files/zip?ids=${r.data.file.id}`, { headers: { cookie: ada.cookie } });
    expect(zip.status).toBe(200);
    expect(Buffer.from(await zip.arrayBuffer()).toString('latin1')).toMatch(/Angebot Mai \(\d\)\.pdf\.url\[InternetShortcut\]/);
    // narrowing the workspaces takes the account away
    expect((await c(admin).put(`/api/admin/drive-accounts/${sa.data.id}`, { opId: op(), label: 'Team', roots: [], workspaceIds: ['00000000-0000-4000-8000-000000000001'] })).status).toBe(200);
    expect((await app.request(`/api/files/${r.data.file.id}/remote/content`, { headers: { cookie: ada.cookie } })).status).toBe(502);
    expect((await c(bob.cookie).get(`/api/projects/${pid}/drives`)).data.accounts.some((a: { personal: boolean }) => !a.personal)).toBe(false);
  });

  it('API tokens cannot reach external storage', async () => {
    const t = await c(ada.cookie).post('/api/me/tokens', { opId: op(), id: crypto.randomUUID(), name: 'x', scope: 'read', expiresInDays: 30 });
    const auth = { authorization: `Bearer ${t.data.secret}` };
    expect((await app.request('/api/me/drives', { headers: auth })).status).toBe(403);
    expect((await app.request(`/api/files/${linked}/remote/content`, { headers: auth })).status).toBe(403);
    const sc = await app.request(`/api/files/${linked}/download`, { headers: auth });
    expect(await sc.text()).toContain('[InternetShortcut]');
  });

  it('the workspace policy switches it off', async () => {
    const pol = (await c(admin).get(`/api/workspaces/${ws}/policies`)).data;
    expect((await c(admin).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: pol.version, policies: { externalStorage: false } })).status).toBe(200);
    expect((await c(bob.cookie).get(`/api/projects/${pid}/drives`)).data).toMatchObject({ allowed: false, accounts: [] });
    expect((await app.request(`/api/files/${linked}/remote/content`, { headers: { cookie: bob.cookie } })).status).toBe(403);
    const pol2 = (await c(admin).get(`/api/workspaces/${ws}/policies`)).data;
    await c(admin).put(`/api/workspaces/${ws}/policies`, { opId: op(), expectedVersion: pol2.version, policies: {} });
  });

  it('OneDrive: Microsoft sign-in with PKCE, links through Graph, follows the download address, refreshes tokens', async () => {
    const { setEndpointsForTests } = await import('../src/modules/drives/adapters.js');
    setEndpointsForTests({ graph: `${base}/v1.0`, login: `${base}/login` });
    // the stand-in is local: mark the service internal (hosts of baseUrl/issuer) – the Microsoft endpoints are the same host here
    const od = await c(admin).post('/api/admin/drives', { opId: op(), kind: 'onedrive', name: 'OneDrive', enabled: true, config: { signIn: 'oauth', clientId: 'app-1', tenant: 'common', internal: true, baseUrl: base }, clientSecret: 's3cret', workspaceIds: [ws] });
    expect(od.status).toBe(201);
    expect(od.data.redirectUri).toBe('http://localhost:3999/api/me/drives/oauth/callback');
    const start = await c(ada.cookie).post(`/api/me/drives/${od.data.id}/oauth`, {});
    expect(start.status).toBe(200);
    const u = new URL(start.data.url);
    expect(u.pathname).toBe('/login/common/oauth2/v2.0/authorize');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('scope')).toContain('Files.Read.All');
    const st = u.searchParams.get('state')!;
    // another person cannot finish Ada's sign-in
    expect((await app.request(`/api/me/drives/oauth/callback?state=${st}&code=good`, { headers: { cookie: bob.cookie } })).status).toBe(400);
    const cb = await app.request(`/api/me/drives/oauth/callback?state=${st}&code=good`, { headers: { cookie: ada.cookie } });
    expect(cb.status).toBe(200);
    expect((await app.request(`/api/me/drives/oauth/callback?state=${st}&code=good`, { headers: { cookie: ada.cookie } })).status).toBe(400);
    const acc = (await c(ada.cookie).get('/api/me/drives')).data.accounts.find((a: { serviceId: string }) => a.serviceId === od.data.id);
    expect(acc).toMatchObject({ account: 'ada@contoso.test', state: 'ok' });
    const roots = (await c(ada.cookie).get(`/api/projects/${pid}/drives/${acc.id}/roots`)).data.items;
    expect(roots.map((r: { id: string }) => r.id)).toEqual(['d1', 'shared']);
    const items = (await c(ada.cookie).get(`/api/projects/${pid}/drives/${acc.id}/items?root=d1`)).data.items;
    expect(items.map((i: { id: string }) => i.id)).toEqual(['d1|f1', 'd1|i1']);
    const r = await c(ada.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), folderId: null, accountId: acc.id, root: 'd1', item: 'd1|i1', mode: 'link' });
    expect(r.status).toBe(201);
    const local = (id: string) => `http://localhost:3999/p/${pid}/dateien?datei=${id}`;
    expect(r.data.file).toMatchObject({ name: 'Microsoft 365 · ' + r.data.file.id.slice(0, 8), link: local(r.data.file.id), size: 0, remote: { kind: 'onedrive', mode: 'personal', mime: 'application/octet-stream' } });
    const status = (cookie: string, id: string) => c(cookie).get(`/api/files/${id}/remote`);
    expect((await status(ada.cookie, r.data.file.id)).data).toMatchObject({ state: 'ok', name: 'Plan.pdf', webUrl: 'https://contoso-my.sharepoint.com/plan' });
    expect((await status(bob.cookie, r.data.file.id)).data.state).toBe('no_account');
    state.library = true;
    const refreshed = await c(ada.cookie).get(`/api/projects/${pid}/drives/${acc.id}/roots`);
    expect(refreshed.data.items).toContainEqual({ id: 'library', kind: 'library', name: 'Review – Documents' });
    const attach = (item: string) => c(ada.cookie).post(`/api/projects/${pid}/files/external`, { opId: op(), folderId: null, accountId: acc.id, root: 'library', item, mode: 'link' });
    expect((await attach('library|mismatch')).status).toBe(404);
    const doc = (await attach('library|i1')).data.file;
    expect(doc.link).toBe(local(doc.id));
    expect(JSON.stringify(doc)).not.toContain('Restricted');
    expect((await status(ada.cookie, doc.id)).data.name).toBe('Restricted.docx');
    const created = await c(ada.cookie).post(`/api/files/${doc.id}/task`, { opId: op(), title: 'Review the proposal' });
    expect(created.status).toBe(201);
    const attached = (await c(bob.cookie).get(`/api/tasks/${created.data.id}/files`)).data.items;
    expect(attached[0]).toMatchObject({ id: doc.id, link: local(doc.id), name: doc.name });
    // Reproduce a reference stored before the Microsoft privacy change.
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    await db.update(schema.file).set({ name: 'Restricted.docx' }).where(eq(schema.file.id, doc.id));
    await db.update(schema.fileVersion).set({ linkUrl: 'https://contoso.sharepoint.com/sites/review/item' }).where(eq(schema.fileVersion.fileId, doc.id));
    for (const needle of ['Microsoft 365', doc.id.slice(0, 8), '365 · ' + doc.id.slice(0, 4)]) {
      const results = await c(bob.cookie).get('/api/search/full?project=' + pid + '&q=' + encodeURIComponent(needle));
      expect(results.data.items).toContainEqual(expect.objectContaining({ id: doc.id, title: doc.name }));
    }
    const versions = (await c(bob.cookie).get(`/api/files/${doc.id}/versions`)).data.items;
    expect(versions[0]).toMatchObject({ link: local(doc.id), size: 0 });
    const archive = await app.request(`/api/projects/${pid}/files/zip?ids=${doc.id}`, { headers: { cookie: bob.cookie } });
    const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
    expect(Buffer.from(entries[doc.name + '.url']!).toString()).toContain('URL=' + local(doc.id));
    state.denied = true;
    expect((await status(ada.cookie, doc.id)).data).toEqual({ state: 'no_access', serviceId: od.data.id, canCopy: false });
    for (const route of ['/api/search?q=Restricted', `/api/projects/${pid}/export.json`, `/api/projects/${pid}/activity`]) {
      const result = await c(ada.cookie).get(route);
      expect(result.status).toBe(200);
      expect(JSON.stringify(result.data)).not.toContain('Restricted.docx');
    }
    // the access token is revoked at the service: Werft refreshes it once and goes on
    state.revoked.add(`at${state.issued}`);
    const dl = await app.request(`/api/files/${r.data.file.id}/remote/content`, { headers: { cookie: ada.cookie } });
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe('Hallo Werft');
    // app access needs a fixed tenant
    expect((await c(admin).post(`/api/admin/drives/${od.data.id}/accounts`, { opId: op(), label: 'Ablage', method: 'app', roots: [{ label: 'Team', ref: 'drive:d1' }], workspaceIds: null })).status).toBe(422);
  });

  it('removing a person removes their connections (personal data)', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const before = await db.select().from(schema.driveAccount).where(eq(schema.driveAccount.userId, bob.id));
    expect(before.length).toBeGreaterThan(0);
    await db.delete(schema.user).where(eq(schema.user.id, bob.id));
    expect(await db.select().from(schema.driveAccount).where(eq(schema.driveAccount.userId, bob.id))).toHaveLength(0);
  });
});
