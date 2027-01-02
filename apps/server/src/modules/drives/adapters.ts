import { XMLParser } from 'fast-xml-parser';
import type { DriveItemDto, DriveKind, DriveListDto, DriveRootDto } from '@werft/contracts';
import { AppError } from '../../app/errors.js';
import { driveFetch, drain, readJson, readText, unavailable, type DriveResponse } from './http.js';

/**
 * ADR 0363: one adapter per kind of service behind the same small interface. Graph serves OneDrive and SharePoint;
 * WebDAV serves OpenCloud (spaces from LibreGraph, content over WebDAV), Nextcloud, Seafile (SeafDAV) and any WebDAV.
 * Item references are opaque to the client: Graph `driveId|itemId`, WebDAV the path below the DAV base.
 */
export interface Conn {
  kind: DriveKind;
  baseUrl: string | undefined;
  /** value for the authorization header (refreshes when needed) */
  auth: (force?: boolean) => Promise<string>;
  trusted: ReadonlySet<string>;
  /** service account roots (null = personal account: the service decides) */
  roots: { label: string; ref: string }[] | null;
  /** user name (Nextcloud DAV path) */
  username: string | null;
  /** app access (Graph client credentials): no /me */
  appOnly: boolean;
}
export interface ItemMeta {
  name: string;
  folder: boolean;
  size: number | null;
  mime: string | null;
  modifiedAt: string | null;
  etag: string | null;
  fileId: string | null;
  webUrl: string | null;
}
export interface Adapter {
  roots(c: Conn): Promise<DriveRootDto[]>;
  list(c: Conn, root: string, folder: string | null): Promise<DriveListDto>;
  meta(c: Conn, root: string, item: string, fileId?: string | null): Promise<ItemMeta>;
  content(c: Conn, root: string, item: string, fileId: string | null, range: string | undefined): Promise<DriveResponse>;
}

/** Endpoints (tests point them at a local stand-in) */
export const endpoints = { graph: 'https://graph.microsoft.com/v1.0', login: 'https://login.microsoftonline.com' };
export function setEndpointsForTests(e: Partial<typeof endpoints>) {
  Object.assign(endpoints, e);
}

const MAX_ITEMS = 1000;

/** Request with authorization; one retry with a fresh token after 401; statuses become Werft errors */
async function call(c: Conn, url: string, init: { method?: string; headers?: Record<string, string>; body?: string; ok?: number[] } = {}): Promise<DriveResponse> {
  let res = await driveFetch(url, { method: init.method, body: init.body, trusted: c.trusted, headers: { ...init.headers, authorization: await c.auth() } });
  if (res.status === 401) {
    drain(res);
    res = await driveFetch(url, { method: init.method, body: init.body, trusted: c.trusted, headers: { ...init.headers, authorization: await c.auth(true) } });
  }
  const ok = init.ok ?? [200, 206, 207];
  if (ok.includes(res.status)) return res;
  drain(res);
  throw statusError(res.status);
}

export function statusError(status: number): AppError {
  if (status === 401) return new AppError(409, 'drive_reauth', 'Der Speicherdienst verlangt eine neue Anmeldung – bitte die Verbindung erneuern.');
  if (status === 403) return new AppError(403, 'drive_no_access', 'Der Speicherdienst verweigert den Zugriff auf diese Datei.');
  if (status === 404 || status === 410) return new AppError(404, 'drive_missing', 'Die Datei gibt es beim Speicherdienst nicht mehr (verschoben oder gelöscht?).');
  if (status === 416) return new AppError(416, 'bad_request', 'Ungültiger Bereich.');
  return unavailable();
}

/* ---------- Graph (OneDrive, SharePoint) ---------- */

interface GraphItem {
  id: string;
  name: string;
  size?: number;
  file?: { mimeType?: string };
  folder?: unknown;
  package?: unknown;
  lastModifiedDateTime?: string;
  webUrl?: string;
  eTag?: string;
  parentReference?: { driveId?: string };
  remoteItem?: GraphItem;
}
const SELECT = '$select=id,name,size,file,folder,package,lastModifiedDateTime,webUrl,eTag,parentReference,remoteItem';
const seg = (v: string) => encodeURIComponent(v);
export function splitGraphRef(ref: string): { drive: string; item: string } {
  const i = ref.indexOf('|');
  if (i <= 0 || i === ref.length - 1) throw new AppError(400, 'bad_request', 'Ungültiger Verweis.');
  return { drive: ref.slice(0, i), item: ref.slice(i + 1) };
}
function graphItem(drive: string, g: GraphItem): DriveItemDto {
  const real = g.remoteItem ?? g;
  const d = g.remoteItem?.parentReference?.driveId ?? g.parentReference?.driveId ?? drive;
  return { id: `${d}|${real.id}`, name: g.name, folder: !!(real.folder || real.package), size: real.size ?? null, mime: real.file?.mimeType ?? null, modifiedAt: real.lastModifiedDateTime ?? null };
}
async function graphPages(c: Conn, first: string, drive: string): Promise<DriveListDto> {
  const items: DriveItemDto[] = [];
  let next: string | undefined = first;
  for (let page = 0; next && page < 10; page++) {
    const data: { value?: GraphItem[]; '@odata.nextLink'?: string } = await readJson(await call(c, next));
    for (const g of data.value ?? []) items.push(graphItem(drive, g));
    next = data['@odata.nextLink'];
    if (items.length >= MAX_ITEMS) break;
  }
  return { items: sortItems(items).slice(0, MAX_ITEMS), truncated: !!next || items.length > MAX_ITEMS };
}
function sortItems(items: DriveItemDto[]) {
  return items.sort((a, b) => (a.folder === b.folder ? a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' }) : a.folder ? -1 : 1));
}

const graph: Adapter = {
  async roots(c) {
    const G = endpoints.graph;
    const out: DriveRootDto[] = [];
    if (c.roots?.length) {
      for (const r of c.roots) {
        const ref = r.ref;
        if (ref.startsWith('site:')) {
          const site = ref.slice(5);
          const m = /^([^:/]+):(\/.*)$/.exec(site);
          const s: { id: string } = await readJson(await call(c, m ? `${G}/sites/${seg(m[1]!)}:${m[2]!.split('/').map(seg).join('/')}?$select=id` : `${G}/sites/${seg(site)}?$select=id`));
          const drives: { value?: { id: string; name: string }[] } = await readJson(await call(c, `${G}/sites/${seg(s.id)}/drives?$select=id,name`));
          for (const d of drives.value ?? []) out.push({ id: d.id, name: `${r.label} – ${d.name}`, kind: 'library' });
        } else if (ref.startsWith('user:')) {
          const d: { id: string } = await readJson(await call(c, `${G}/users/${seg(ref.slice(5))}/drive?$select=id`));
          out.push({ id: d.id, name: r.label, kind: 'personal' });
        } else if (ref.startsWith('drive:')) {
          const d: { id: string } = await readJson(await call(c, `${G}/drives/${seg(ref.slice(6))}?$select=id`));
          out.push({ id: d.id, name: r.label, kind: 'library' });
        }
      }
      return out;
    }
    if (c.appOnly) return out;
    const me: { id: string } = await readJson(await call(c, `${G}/me/drive?$select=id`));
    out.push({ id: me.id, name: '', kind: 'personal' }, { id: 'shared', name: '', kind: 'shared' });
    // SharePoint libraries of followed sites (only with the permission; missing permission is not an error)
    try {
      const sites: { value?: { id: string; displayName?: string }[] } = await readJson(await call(c, `${G}/me/followedSites?$select=id,displayName`));
      for (const s of (sites.value ?? []).slice(0, 20)) {
        const drives: { value?: { id: string; name: string }[] } = await readJson(await call(c, `${G}/sites/${seg(s.id)}/drives?$select=id,name`));
        for (const d of drives.value ?? []) out.push({ id: d.id, name: `${s.displayName ?? ''} – ${d.name}`, kind: 'library' });
      }
    } catch (e) {
      if (!(e instanceof AppError) || !['drive_no_access', 'drive_missing', 'drive_unavailable'].includes(e.code)) throw e;
    }
    return out;
  },
  async list(c, root, folder) {
    const G = endpoints.graph;
    if (!folder && root === 'shared') return graphPages(c, `${G}/me/drive/sharedWithMe?${SELECT}`, root);
    const { drive, item } = folder ? splitGraphRef(folder) : { drive: root, item: 'root' };
    const path = item === 'root' ? `${G}/drives/${seg(drive)}/root/children` : `${G}/drives/${seg(drive)}/items/${seg(item)}/children`;
    return graphPages(c, `${path}?$top=200&${SELECT}`, drive);
  },
  async meta(c, _root, ref, fileId) {
    const { drive, item } = splitGraphRef(ref);
    const g: GraphItem = await readJson(await call(c, `${endpoints.graph}/drives/${seg(drive)}/items/${seg(item)}?${SELECT}`));
    if (g.id !== item || (fileId && fileId !== item) || (g.parentReference?.driveId && g.parentReference.driveId !== drive)) throw statusError(404);
    return { name: g.name, folder: !!(g.folder || g.package), size: g.size ?? null, mime: g.file?.mimeType ?? null, modifiedAt: g.lastModifiedDateTime ?? null, etag: g.eTag ?? null, fileId: g.id, webUrl: g.webUrl ?? null };
  },
  async content(c, _root, ref, fileId, range) {
    const { drive, item } = splitGraphRef(ref);
    if (fileId && fileId !== item) throw statusError(404);
    return call(c, `${endpoints.graph}/drives/${seg(drive)}/items/${seg(item)}/content`, { headers: range ? { range } : {} });
  },
};

/* ---------- WebDAV (OpenCloud, Nextcloud, SeafDAV, any WebDAV) ---------- */

const PROPFIND = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:displayname/><d:getcontentlength/><d:getcontenttype/><d:getlastmodified/><d:getetag/><d:resourcetype/><oc:fileid/><oc:size/></d:prop></d:propfind>`;
const xml = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, isArray: (name) => name === 'response' || name === 'propstat' });

/** Path below the DAV base: starts with '/', no '..', no empty or dot segments */
export function cleanPath(raw: string): string {
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..' || p.includes('\0'))) throw new AppError(400, 'bad_request', 'Ungültiger Pfad.');
  return '/' + parts.join('/');
}
const encPath = (p: string) => (p === '/' ? '/' : p.split('/').map(seg).join('/'));
/** keep `$` and `!` of OpenCloud resource ids readable */
const segId = (v: string) => seg(v).replace(/%24/g, '$').replace(/%21/g, '!');

function davBase(c: Conn, root: string): string {
  const base = c.baseUrl ?? '';
  if (c.kind === 'opencloud') return `${base}/dav/spaces/${segId(root)}`;
  if (c.kind === 'nextcloud') return `${base}/remote.php/dav/files/${seg(c.username ?? '')}`;
  return base;
}
/** WebDAV roots: OpenCloud space id; otherwise `dav` (whole tree) or `path:/folder` (service account roots) */
function rootPath(c: Conn, root: string): string {
  if (c.kind === 'opencloud') return '/';
  if (root === 'dav') return '/';
  if (root.startsWith('path:')) return cleanPath(root.slice(5));
  throw new AppError(400, 'bad_request', 'Ungültiger Bereich.');
}
/** an item must lie below its root */
function inside(c: Conn, root: string, item: string): string {
  const p = cleanPath(item);
  const r = rootPath(c, root);
  if (r !== '/' && p !== r && !p.startsWith(r + '/')) throw new AppError(404, 'drive_missing', 'Diese Datei liegt außerhalb des freigegebenen Bereichs.');
  return p;
}
const davUrl = (c: Conn, root: string, path: string) => (path === '/' ? davBase(c, root) : davBase(c, root) + encPath(path));

interface DavProp {
  displayname?: string;
  getcontentlength?: string;
  getcontenttype?: string;
  getlastmodified?: string;
  getetag?: string;
  resourcetype?: unknown;
  fileid?: string;
  size?: string;
}
interface DavEntry extends ItemMeta {
  strongTag: string | null;
  path: string;
}
async function propfind(c: Conn, root: string, path: string, depth: '0' | '1'): Promise<DavEntry[]> {
  // collections are listed with a trailing slash (otherwise many servers redirect)
  const plain = davUrl(c, root, path);
  const url = depth === '1' && !plain.endsWith('/') ? plain + '/' : plain;
  const res = await call(c, url, { method: 'PROPFIND', headers: { depth, 'content-type': 'application/xml; charset=utf-8' }, body: PROPFIND, ok: [207] });
  return davEntries(c, root, url, res);
}

async function davEntries(c: Conn, root: string, url: string, res: DriveResponse): Promise<DavEntry[]> {
  const text = await readText(res, 8 * 1024 * 1024);
  let parsed: { multistatus?: { response?: { href?: string; propstat?: { prop?: DavProp; status?: string }[] }[] } };
  try {
    parsed = xml.parse(text);
  } catch {
    throw unavailable('Der Speicherdienst hat keine gültige Antwort geliefert.');
  }
  const basePath = new URL(davBase(c, root) + '/').pathname.replace(/\/+$/, '');
  const out: DavEntry[] = [];
  for (const r of parsed.multistatus?.response ?? []) {
    const prop = (r.propstat ?? []).find((p) => String(p.status ?? '').includes(' 200'))?.prop;
    if (!prop || !r.href) continue;
    let hrefPath: string;
    try {
      hrefPath = decodeURIComponent(new URL(r.href, url).pathname);
    } catch {
      continue;
    }
    const decodedBase = decodeURIComponent(basePath);
    if (hrefPath !== decodedBase && !hrefPath.startsWith(decodedBase + '/')) continue;
    const rel = cleanPath(hrefPath.slice(decodedBase.length));
    const isFolder = typeof prop.resourcetype === 'object' && prop.resourcetype !== null && 'collection' in (prop.resourcetype as object);
    const name = rel === '/' ? (prop.displayname ?? '') : (rel.split('/').pop() ?? '');
    const size = Number(prop.getcontentlength ?? prop.size);
    const modified = prop.getlastmodified ? new Date(prop.getlastmodified) : null;
    out.push({
      path: rel,
      strongTag: prop.getetag && /^"[!#-~]+"$/.test(prop.getetag) ? prop.getetag : null,
      name,
      folder: isFolder,
      size: isFolder || !Number.isFinite(size) ? null : size,
      mime: isFolder ? null : (prop.getcontenttype || null),
      modifiedAt: modified && !Number.isNaN(modified.getTime()) ? modified.toISOString() : null,
      etag: prop.getetag ? String(prop.getetag).replace(/^W\//, '').replace(/"/g, '') : null,
      fileId: prop.fileid ? String(prop.fileid) : null,
      webUrl: null,
    });
  }
  return out;
}
function webUrlOf(c: Conn, root: string, e: DavEntry): string {
  if (c.kind === 'opencloud' && e.fileId) return `${c.baseUrl}/f/${seg(e.fileId)}`;
  if (c.kind === 'nextcloud' && e.fileId) return `${c.baseUrl}/f/${seg(e.fileId.replace(/^0+/, '').replace(/oc.*$/, ''))}`;
  return davUrl(c, root, e.path);
}

function checkNextcloudEntry(e: DavEntry | undefined, path: string, fileId?: string | null): asserts e is DavEntry {
  if (!e || e.path !== path || !e.fileId || (fileId !== undefined && e.fileId !== fileId)) throw statusError(404);
}

async function findNextcloudFile(c: Conn, root: string, fileId: string) {
  if (!c.username || !/^[0-9]+$/.test(fileId)) return null;
  const url = `${c.baseUrl}/remote.php/dav/`;
  const scope = '/files/' + seg(c.username) + encPath(rootPath(c, root));
  const body = `<d:searchrequest xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:basicsearch>
    <d:select><d:prop><oc:fileid/><d:resourcetype/></d:prop></d:select>
    <d:from><d:scope><d:href>${scope}</d:href><d:depth>infinity</d:depth></d:scope></d:from>
    <d:where><d:eq><d:prop><oc:fileid/></d:prop><d:literal>${fileId}</d:literal></d:eq></d:where>
    <d:limit><d:nresults>2</d:nresults></d:limit></d:basicsearch></d:searchrequest>`;
  const res = await call(c, url, { method: 'SEARCH', headers: { 'content-type': 'text/xml; charset=utf-8' }, body, ok: [207, 405, 501] });
  if (res.status !== 207) {
    drain(res);
    return null;
  }
  return davEntries(c, root, url, res);
}

async function nextcloudEntry(c: Conn, root: string, path: string, fileId?: string | null) {
  let entries: DavEntry[];
  try {
    entries = await propfind(c, root, path, '0');
  } catch (error) {
    if (!fileId || !(error instanceof AppError) || error.code !== 'drive_missing') throw error;
    const found = await findNextcloudFile(c, root, fileId);
    let matches: DavEntry[];
    if (found === null) {
      // Servers without SEARCH can still resolve a rename in the same folder.
      const parent = inside(c, root, path.slice(0, path.lastIndexOf('/')) || '/');
      const siblings = await propfind(c, root, parent, '1');
      matches = siblings.filter(e => !e.folder && e.fileId === fileId &&
        (e.path.slice(0, e.path.lastIndexOf('/')) || '/') === parent);
    } else {
      matches = found.filter(e => !e.folder && e.fileId === fileId);
    }
    if (matches.length !== 1) throw error;
    path = inside(c, root, matches[0]!.path);
    entries = await propfind(c, root, path, '0');
  }
  const [entry] = entries;
  checkNextcloudEntry(entry, path, fileId);
  return entry;
}

const webdav: Adapter = {
  async roots(c) {
    if (c.kind === 'opencloud') {
      const data: { value?: { id: string; name: string; driveType?: string; root?: { deleted?: unknown } }[] } = await readJson(await call(c, `${c.baseUrl}/graph/v1.0/me/drives`));
      const kinds: Record<string, DriveRootDto['kind']> = { personal: 'personal', project: 'project', virtual: 'shared' };
      return (data.value ?? [])
        .filter((d) => d.driveType && d.driveType in kinds && !d.root?.deleted)
        .map((d) => ({ id: d.id, name: d.driveType === 'personal' || d.driveType === 'virtual' ? '' : d.name, kind: kinds[d.driveType!]! }))
        .sort((a, b) => ['personal', 'shared', 'project'].indexOf(a.kind) - ['personal', 'shared', 'project'].indexOf(b.kind) || a.name.localeCompare(b.name));
    }
    const paths = (c.roots ?? []).filter((r) => r.ref.startsWith('path:'));
    if (paths.length) return paths.map((r) => ({ id: `path:${cleanPath(r.ref.slice(5))}`, name: r.label, kind: 'folder' as const }));
    return [{ id: 'dav', name: '', kind: 'personal' }];
  },
  async list(c, root, folder) {
    const path = folder ? inside(c, root, folder) : rootPath(c, root);
    const entries = await propfind(c, root, path, '1');
    const items = entries
      .filter((e) => e.path !== path)
      .map((e) => ({ id: e.path, name: e.name, folder: e.folder, size: e.size, mime: e.mime, modifiedAt: e.modifiedAt }));
    return { items: sortItems(items).slice(0, MAX_ITEMS), truncated: items.length > MAX_ITEMS };
  },
  async meta(c, root, item, fileId) {
    const path = inside(c, root, item);
    try {
      const e = c.kind === 'nextcloud' ? await nextcloudEntry(c, root, path, fileId) : (await propfind(c, root, path, '0'))[0];
      if (!e) throw statusError(404);
      return { ...e, webUrl: webUrlOf(c, root, e) };
    } catch (err) {
      // OpenCloud: other people see a shared file at another path – address it by its id
      if (c.kind === 'opencloud' && fileId && err instanceof AppError && (err.code === 'drive_missing' || err.code === 'drive_no_access')) {
        const [e] = await propfind(c, fileId, '/', '0');
        if (!e) throw err;
        return { ...e, name: e.name || item.split('/').pop() || '', webUrl: webUrlOf(c, root, { ...e, fileId: e.fileId ?? fileId }) };
      }
      throw err;
    }
  },
  async content(c, root, item, fileId, range) {
    const path = inside(c, root, item);
    if (c.kind === 'nextcloud') {
      const entry = await nextcloudEntry(c, root, path, fileId);
      if (entry.folder || !entry.strongTag) throw unavailable();
      // Bind the read to the version just checked, even if the path is reused between requests.
      const res = await call(c, davUrl(c, root, entry.path), {
        headers: { ...(range ? { range } : {}), 'if-match': entry.strongTag },
        ok: [200, 206],
      });
      if (res.headers.etag !== entry.strongTag) {
        drain(res);
        throw unavailable();
      }
      return res;
    }
    try {
      return await call(c, davUrl(c, root, path), { headers: range ? { range } : {} });
    } catch (err) {
      if (c.kind === 'opencloud' && fileId && err instanceof AppError && (err.code === 'drive_missing' || err.code === 'drive_no_access')) return call(c, davUrl(c, fileId, '/'), { headers: range ? { range } : {} });
      throw err;
    }
  },
};

export const adapterOf = (kind: DriveKind): Adapter => (kind === 'onedrive' ? graph : webdav);
