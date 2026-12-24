import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from '../../app/config.js';
import { AppError } from '../../app/errors.js';

/**
 * ADR 0363: tokens and passwords of storage accounts are sealed with a key derived from WERFT_SECRET and bound to the
 * row (additional data = account id), so a sealed value copied to another row does not open.
 */
const key = () => createHmac('sha256', config.secret).update('werft:drives:v1').digest();

export function sealFor(value: unknown, owner: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function openFor<T>(value: string, owner: string): T {
  try {
    const [v, iv, tag, data] = value.split('.');
    if (v !== '1' || !iv || !tag || !data) throw new Error('format');
    const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(owner));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8')) as T;
  } catch {
    throw new AppError(409, 'drive_reauth', 'Der Zugang kann nicht mehr geöffnet werden – bitte die Verbindung erneuern.');
  }
}

export const hashState = (state: string) => createHash('sha256').update(state).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
