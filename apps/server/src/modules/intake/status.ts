import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../../app/config.js';

/** Statuszugang zum Vorgang: Vorgangs-ID + HMAC – nicht erratbar, ohne eigene Speicherung, endet mit dem Vorgang */
export function statusToken(itemId: string): string {
  const id = Buffer.from(itemId.replace(/-/g, ''), 'hex').toString('base64url');
  return id + createHmac('sha256', config.secret).update(`status:${itemId}`).digest('base64url').slice(0, 27);
}
export function itemOfStatus(token: string): string | null {
  if (!/^[A-Za-z0-9_-]{49}$/.test(token)) return null;
  const hex = Buffer.from(token.slice(0, 22), 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const want = Buffer.from(statusToken(id));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

