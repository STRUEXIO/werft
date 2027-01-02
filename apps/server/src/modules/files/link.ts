import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LINK_FILE_MIME } from '@werft/contracts';
import { config } from '../../app/config.js';
import { notFound, unprocessable } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import type { ProjectCtx } from '../tasks/service.js';
import * as repo from './repository.js';
import { upload } from './service.js';

/**
 * ADR 0306: a link in the files is an ordinary file whose blob is an Internet shortcut (`.url`, opens in every
 * desktop) and whose version carries the address (`file_version.link_url`). Folders, rights, versions, trash, copy,
 * share links and ZIP downloads therefore work unchanged. Werft fetches the address only when the instance allows it
 * (ADR 0318: title suggestion, link check – `linkLookup.ts`).
 */
export const shortcut = (url: string) => `[InternetShortcut]\r\nURL=${url}\r\n`;

/** Name of the entry: the title, made safe for a file name, ending in `.url` */
export function linkName(title: string) {
  const base = title.replace(/[/\\\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.url$/i, '').slice(0, 200) || 'Link';
  return `${base}.url`;
}

export async function stageShortcut(url: string) {
  const bytes = Buffer.from(shortcut(url), 'utf8');
  const tmp = path.join(config.dataDir, 'tmp');
  await mkdir(tmp, { recursive: true });
  const tmpPath = path.join(tmp, randomUUID());
  await writeFile(tmpPath, bytes, { flag: 'wx' });
  return { tmpPath, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/** New link – same name in the folder gets a number (a link is never silently a version of another file) */
export async function createLink(ctx: ProjectCtx, input: { opId: string; folderId: string | null; title: string; url: string }) {
  return upload(ctx, { opId: input.opId, folderId: input.folderId, same: 'new', name: linkName(input.title), mime: LINK_FILE_MIME, upload: await stageShortcut(input.url), linkUrl: input.url });
}

/** Change the address: a new version of the same entry (old addresses stay in the version history) */
export async function updateLink(ctx: ProjectCtx, fileId: string, input: { opId: string; expectedVersion: number; url: string }) {
  const f = await repo.fileDto(db, ctx.projectId, fileId, ctx.access, ctx.actor.id);
  if (!f || f.deletedAt) throw notFound();
  if (!f.link) throw unprocessable('Diese Datei ist kein Link.');
  if (f.remote) throw unprocessable('Eine verknüpfte Datei aus einem Speicherdienst hat keine eigene Adresse.');
  return upload(ctx, { opId: input.opId, folderId: null, fileId, expectedVersion: input.expectedVersion, name: f.name, mime: LINK_FILE_MIME, upload: await stageShortcut(input.url), linkUrl: input.url });
}
