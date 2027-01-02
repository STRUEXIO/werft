import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { beforeEach, expect, it, vi } from 'vitest';
import { adapterOf, type Conn } from './adapters.js';
import { driveFetch } from './http.js';

vi.mock('./http.js', async (original) => ({ ...await original<typeof import('./http.js')>(), driveFetch: vi.fn() }));
const fetch = vi.mocked(driveFetch);
const adapter = adapterOf('nextcloud');
const conn: Conn = { kind: 'nextcloud', baseUrl: 'https://cloud.example', username: 'pilot', auth: async () => 'test', trusted: new Set(), roots: null, appOnly: false };
const file = '/plan.pdf';
const url = conn.baseUrl + '/remote.php/dav/files/pilot' + file;
function reply(status: number, body = '', etag = '"current"') {
  fetch.mockResolvedValueOnce({ status, url, headers: { etag }, body: Readable.from([Buffer.from(body)]) as IncomingMessage });
}
function metadata(id: string, tag = '"current"') {
  reply(207, `<multistatus><response><href>${url}</href><propstat><prop><fileid>${id}</fileid><getetag>${tag}</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`);
}
const read = () => adapter.content(conn, 'dav', file, '42', 'bytes=0-9');
beforeEach(() => { fetch.mockReset(); });

it('binds range reads to the current version of the original file', async () => {
  metadata('42');
  reply(206);
  expect((await read()).status).toBe(206);
  expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({ 'if-match': '"current"', range: 'bytes=0-9' });
});
it.each(['43', ''])('rejects a replaced or unidentified file (%s) before reading', async id => {
  metadata(id);
  await expect(adapter.meta(conn, 'dav', file, '42')).rejects.toMatchObject({ code: 'drive_missing' });
  metadata(id);
  await expect(read()).rejects.toMatchObject({ code: 'drive_missing' });
  expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['PROPFIND', 'PROPFIND']);
});
it('withholds a response if the provider ignored the precondition', async () => {
  metadata('42');
  reply(200, 'replacement', '"other"');
  await expect(read()).rejects.toMatchObject({ code: 'drive_unavailable' });
});
it('rejects weak validators before requesting content', async () => {
  metadata('42', 'W/"weak"');
  await expect(read()).rejects.toMatchObject({ code: 'drive_unavailable' });
  expect(fetch).toHaveBeenCalledTimes(1);
});
it.each([[401, 'drive_reauth'], [403, 'drive_no_access'], [404, 'drive_missing'], [503, 'drive_unavailable']] as const)('handles provider status %i', async (status, code) => {
  reply(status);
  reply(status);
  await expect(read()).rejects.toMatchObject({ code });
});
it('does not retry a failed precondition without the validator', async () => {
  metadata('42');
  reply(412);
  await expect(read()).rejects.toMatchObject({ code: 'drive_unavailable' });
  expect(fetch).toHaveBeenCalledTimes(2);
});

function listing(...names: string[]) {
  const rows = names.map(name => `<response><href>${url.replace('plan.pdf', name)}</href><propstat><prop><fileid>42</fileid><getetag>"current"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response>`);
  reply(207, '<multistatus>' + rows.join('') + '</multistatus>');
}
it('rechecks the renamed sibling before showing its name or reading a range', async () => {
  for (const action of ['status', 'read']) {
    reply(404);
    listing('revision%20100%25.pdf');
    listing('revision%20100%25.pdf');
    if (action === 'status') {
      expect((await adapter.meta(conn, 'dav', file, '42')).name).toBe('revision 100%.pdf');
    } else {
      reply(206);
      await read();
      expect(fetch.mock.calls.at(-1)?.[0]).toBe(url.replace('plan.pdf', 'revision%20100%25.pdf'));
    }
  }
});
it('does not follow ambiguous or out-of-folder matches', async () => {
  for (const names of [['a.pdf', 'b.pdf'], ['other/plan.pdf']]) {
    reply(404);
    reply(405);
    listing(...names);
    await expect(read()).rejects.toMatchObject({ code: 'drive_missing' });
  }
  expect(fetch).toHaveBeenCalledTimes(6);
});
it('does not search for a sibling after access is revoked', async () => {
  reply(403);
  await expect(read()).rejects.toMatchObject({ code: 'drive_no_access' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('resolves a move by ID within the configured root and checks the new path before reading', async () => {
  reply(404);
  listing('Team/Final/plan.pdf');
  listing('Team/Final/plan.pdf');
  reply(200);
  await adapter.content(conn, 'path:/Team', '/Team/plan.pdf', '42', undefined);
  const search = fetch.mock.calls[1]?.[1];
  expect(search?.method).toBe('SEARCH');
  expect(search?.body).toContain('<d:href>/files/pilot/Team</d:href>');
  expect(search?.body).toContain('<d:literal>42</d:literal>');
  expect(fetch.mock.calls[2]?.[1]?.method).toBe('PROPFIND');
  expect(fetch.mock.calls[3]?.[0]).toBe(url.replace('plan.pdf', 'Team/Final/plan.pdf'));
});
it('rejects search results outside the authorized folder and ambiguous results', async () => {
  for (const names of [['Team2/plan.pdf'], ['Team/a.pdf', 'Team/b.pdf']]) {
    reply(404);
    listing(...names);
    await expect(adapter.meta(conn, 'path:/Team', '/Team/plan.pdf', '42')).rejects.toMatchObject({ code: 'drive_missing' });
  }
  expect(fetch).toHaveBeenCalledTimes(4);
});
it('stops if access is revoked between search and recheck', async () => {
  reply(404);
  listing('Final/plan.pdf');
  reply(403);
  await expect(read()).rejects.toMatchObject({ code: 'drive_no_access' });
  expect(fetch).toHaveBeenCalledTimes(3);
});
