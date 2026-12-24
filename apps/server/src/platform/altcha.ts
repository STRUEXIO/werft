import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from '../app/config.js';

/**
 * ADR 0317: proof-of-work challenge in the format of the ALTCHA protocol (https://altcha.org) – self-contained, no
 * third party, no cookies. The browser searches the number n in [0, max] with SHA-256(salt + n) = challenge; the
 * server only checks the signature, the solution and the expiry. Costs a person about a second, a flood of
 * submissions a lot of computing time.
 */
export const CHALLENGE_MAX = 60_000;
const VALID_MS = 20 * 60_000;

const key = () => createHmac('sha256', config.secret).update('werft:altcha').digest();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const sign = (challenge: string) => createHmac('sha256', key()).update(challenge).digest('hex');

export interface Challenge {
  algorithm: 'SHA-256';
  challenge: string;
  salt: string;
  signature: string;
  maxnumber: number;
}
export interface Solution {
  algorithm: string;
  challenge: string;
  number: number;
  salt: string;
  signature: string;
}

export function createChallenge(scope: string, now = Date.now()): Challenge {
  const expires = Math.floor((now + VALID_MS) / 1000);
  // the scope (form) is part of the signed salt – a solution only works for this form
  const salt = `${randomBytes(12).toString('hex')}?expires=${expires}&scope=${encodeURIComponent(scope)}`;
  const challenge = sha256(salt + randomInt(0, CHALLENGE_MAX + 1));
  return { algorithm: 'SHA-256', challenge, salt, signature: sign(challenge), maxnumber: CHALLENGE_MAX };
}

/** Valid: the challenge and its expiry (for the „used once“ record); otherwise a reason for logs and tests */
export function verifySolution(raw: unknown, scope: string, now = Date.now()): { ok: true; challenge: string; expiresAt: Date } | { ok: false; reason: string } {
  let s: Partial<Solution>;
  try {
    s = typeof raw === 'string' ? (JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Partial<Solution>) : ((raw ?? {}) as Partial<Solution>);
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (s.algorithm !== 'SHA-256' || typeof s.challenge !== 'string' || typeof s.salt !== 'string' || typeof s.signature !== 'string' || !Number.isInteger(s.number)) return { ok: false, reason: 'format' };
  if (!/^[0-9a-f]{64}$/.test(s.challenge) || !/^[0-9a-f]{64}$/.test(s.signature) || s.salt.length > 300) return { ok: false, reason: 'format' };
  const params = new URLSearchParams(s.salt.split('?')[1] ?? '');
  const expires = Number(params.get('expires'));
  if (!Number.isFinite(expires) || expires * 1000 < now) return { ok: false, reason: 'expired' };
  if (params.get('scope') !== scope) return { ok: false, reason: 'scope' };
  const want = Buffer.from(sign(s.challenge), 'hex');
  if (!timingSafeEqual(want, Buffer.from(s.signature, 'hex'))) return { ok: false, reason: 'signature' };
  if (s.number! < 0 || s.number! > CHALLENGE_MAX || sha256(s.salt + s.number) !== s.challenge) return { ok: false, reason: 'solution' };
  return { ok: true, challenge: s.challenge, expiresAt: new Date(expires * 1000) };
}
