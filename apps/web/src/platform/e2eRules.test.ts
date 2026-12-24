import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Check 0.111 F07: `waitForFunction` with async predicate does not wait – E2E uses `untilIn`/`until` */
describe('E2E rules', () => {
  it('no waitForFunction with async predicate', () => {
    const dir = join(__dirname, '../../../../tests/e2e');
    const bad = readdirSync(dir)
      .filter((f) => f.endsWith('.cjs'))
      .filter((f) => /waitForFunction\(\s*async/.test(readFileSync(join(dir, f), 'utf8')));
    expect(bad).toEqual([]);
  });
});
