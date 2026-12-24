import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TEXT_FILE_MAX_BYTES, textFileFormat, type TextFileDto } from '@werft/contracts';
import { config } from '../../app/config.js';
import { notFound, unprocessable } from '../../app/errors.js';
import { db } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import type { ProjectCtx } from '../tasks/service.js';
import * as repo from './repository.js';
import { forDownload, upload } from './service.js';

/** Datei und Inhalt werden an dieselbe unveränderliche Fassung gebunden. */
export async function readText(ctx: ProjectCtx, id: string): Promise<TextFileDto> {
  const file = await repo.fileDto(db, ctx.projectId, id, ctx.access, ctx.actor.id);
  if (!file || file.deletedAt) throw notFound();
  const format = textFileFormat(file.name, file.mime);
  if (!format || file.size > TEXT_FILE_MAX_BYTES) throw unprocessable('Nur TXT- und Markdown-Dateien bis 512 KB können hier bearbeitet werden.');
  const versions = await repo.versions(db, ctx.projectId, id, null);
  const current = versions.find(v => v.number === file.versionNumber);
  if (!current) throw notFound();
  const stored = await forDownload(ctx.projectId, id, current.id);
  if (!stored) throw notFound();
  const bytes = await storage.readAll(stored.storageKey).catch(() => { throw notFound('Die Datei fehlt im Speicher.'); });
  if (bytes.length > TEXT_FILE_MAX_BYTES) throw unprocessable('Nur TXT- und Markdown-Dateien bis 512 KB können hier bearbeitet werden.');
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (content.includes('\0')) throw new Error('binary');
    return { file, format, content };
  } catch { throw unprocessable('Diese Datei ist kein gültiger UTF-8-Text.'); }
}

export async function saveText(ctx: ProjectCtx, input: { opId: string; content: string; name: string; folderId: string | null; fileId?: string; expectedVersion?: number; originalMime?: string }) {
  const format = textFileFormat(input.name, input.originalMime ?? 'text/plain');
  if (!format) throw unprocessable('Nur TXT- und Markdown-Dateien bis 512 KB können hier bearbeitet werden.');
  const bytes = Buffer.from(input.content, 'utf8');
  if (bytes.length > TEXT_FILE_MAX_BYTES || input.content.includes('\0')) throw unprocessable('Nur TXT- und Markdown-Dateien bis 512 KB können hier bearbeitet werden.');
  // Auch eine leere neue Textdatei ist sinnvoll; der allgemeine Upload weist leere Dateien weiterhin ab.
  const tmp = path.join(config.dataDir, 'tmp');
  await mkdir(tmp, { recursive: true });
  const tmpPath = path.join(tmp, randomUUID());
  await writeFile(tmpPath, bytes, { flag: 'wx' });
  return upload(ctx, { ...input, mime: format === 'md' ? 'text/markdown' : 'text/plain', upload: { tmpPath, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } });
}
