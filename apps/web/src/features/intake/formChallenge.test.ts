import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { solveChallenge } from './formChallenge.js';

describe('solveChallenge (ADR 0317)', () => {
  it('finds the number and delivers the solution in ALTCHA format', async () => {
    const salt = 'abc?expires=9999999999&scope=f1';
    const challenge = createHash('sha256').update(salt + 4321).digest('hex');
    const out = JSON.parse(atob(await solveChallenge({ algorithm: 'SHA-256', challenge, salt, signature: 's'.repeat(64), maxnumber: 10_000 })));
    expect(out).toEqual({ algorithm: 'SHA-256', challenge, number: 4321, salt, signature: 's'.repeat(64) });
  });
});
