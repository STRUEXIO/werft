import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Nachprüfung 0.111 F07: `waitForFunction` mit async-Prädikat wartet nicht – E2E nutzt `untilIn`/`until` */
describe('E2E-Regeln', () => {
  it('kein waitForFunction mit async-Prädikat', () => {
    const dir = join(__dirname, '../../../../tests/e2e');
    const bad = readdirSync(dir)
      .filter((f) => f.endsWith('.cjs'))
      .filter((f) => /waitForFunction\(\s*async/.test(readFileSync(join(dir, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});
