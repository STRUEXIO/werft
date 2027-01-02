import { createHash } from 'node:crypto';

// Retries must stage identical bytes so the upload operation can replay its original result.
export function projectShortcut(origin: string, projectId: string, actorId: string, opId: string, label: string) {
  const digest = createHash('sha256').update(JSON.stringify(['drive-shortcut', projectId, actorId, opId])).digest();
  digest[6] = (digest[6]! & 15) | 128;
  digest[8] = (digest[8]! & 63) | 128;
  const hex = digest.toString('hex');
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
  return localShortcut(origin, projectId, id, label);
}

export function localShortcut(origin: string, projectId: string, id: string, label: string) {
  return { id, url: `${origin}/p/${projectId}/dateien?datei=${id}`, name: `${label} · ${id.slice(0, 8)}` };
}

export function protectedLabel(kind: string | undefined) {
  if (!kind) return 'Cloud';
  if (kind === 'nextcloud') return 'Nextcloud';
  if (kind === 'onedrive') return 'Microsoft 365';
  return undefined;
}
