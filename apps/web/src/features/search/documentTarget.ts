import { newOpId } from '../../platform/api.js';
import type { SearchContentHit } from '@werft/contracts';

let pending: { hash: string; query: string; expires: number } | undefined;

// Keep Office search terms out of file URLs and browser storage.
export function documentHash(hit: SearchContentHit, query: string) {
  if (hit.kind !== 'file' || !hit.documentVersion || !hit.excerpt) return '';
  const prefix = 'find-' + hit.id + '-' + hit.documentVersion + '-';
  if (hit.documentPage) return '#' + prefix + hit.documentPage;
  if (!query.trim()) return '';
  const hash = prefix + newOpId();
  pending = { hash, query, expires: Date.now() + 120000 };
  setTimeout(() => { if (pending?.hash === hash) pending = undefined; }, 120000);
  return '#' + hash;
}

export function documentTarget(hash: string, fileId: string, version: number) {
  const prefix = 'find-' + fileId + '-' + version + '-';
  if (!hash.startsWith(prefix)) return;
  const suffix = hash.slice(prefix.length);
  if (/^[1-9][0-9]?$/.test(suffix) && Number(suffix) <= 80) return Number(suffix);
  if (pending?.hash === hash && pending.expires > Date.now()) return pending.query;
}

export async function uniquePage(pages: number, query: string, read: (page: number) => Promise<string>, signal: AbortSignal) {
  const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  const term = normalize(query);
  if (!term || pages > 80) return 0;
  let found = 0;
  for (let n = 1; n <= pages; n++) {
    signal.throwIfAborted();
    if (normalize(await read(n)).includes(term)) {
      if (found) return 0;
      found = n;
    }
  }
  return found;
}
