import type { FormChallengeDto } from '@werft/contracts';

/**
 * ADR 0317: solve the form's computing task (ALTCHA protocol) – search n with SHA-256(salt + n) = challenge. Runs in
 * small steps so the page stays usable; usually well under two seconds, also on a phone. Returns the base64 payload.
 */
export async function solveChallenge(c: FormChallengeDto, signal?: AbortSignal): Promise<string> {
  const enc = new TextEncoder();
  const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
  const BATCH = 200;
  for (let start = 0; start <= c.maxnumber; start += BATCH) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const end = Math.min(c.maxnumber, start + BATCH - 1);
    const tries: Promise<ArrayBuffer>[] = [];
    for (let n = start; n <= end; n++) tries.push(crypto.subtle.digest('SHA-256', enc.encode(c.salt + n)));
    const hashes = await Promise.all(tries);
    const hit = hashes.findIndex((h) => hex(h) === c.challenge);
    if (hit >= 0) return btoa(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: start + hit, salt: c.salt, signature: c.signature }));
  }
  throw new Error('unsolved');
}
