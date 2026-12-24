import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * ADR 0132 Design contract: distances only from the common scale 4/8/12/16/24/32 px (tailwind 1/2/3/4/6/8; 0,
 * px and 0.5 for small sizes in plaques)`env(safe-area-inset-…)`.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const ON_SCALE = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') || f === 'index.css').sort();
const ALLOWED = new Set(['0', 'px', '0.5', '1', '2', '3', '4', '6', '8']);
const SPACING = /(?<![\w-])-?(?:m|p|gap|space)(?:[xytrblse])?(?:-[xy])?-(\[[^\]]*\]|\d+(?:\.\d+)?|px)(?![\w.])/g;

export function offScale(src: string): string[] {
  const bad: string[] = [];
  for (const m of src.matchAll(SPACING)) if (!ALLOWED.has(m[1]!) && !m[1]!.includes('env(')) bad.push(m[0]);
  return bad;
}

describe('Spacing scale', () => {
  it('Detection of the variance', () => {
    expect(offScale('className="gap-1.5 p-4 mt-5 space-y-6 px-[13px] -ml-2 size-5"')).toEqual(['gap-1.5', 'mt-5', 'px-[13px]']);
  });
  it('All surface files use only the scale', () => {
    expect(ON_SCALE.length).toBeGreaterThan(100);
    const bad = ON_SCALE.flatMap((f) => offScale(readFileSync(`${ROOT}/${f}`, 'utf8')).map((x) => `${f}: ${x}`));
    expect(bad).toEqual([]);
  });
});
