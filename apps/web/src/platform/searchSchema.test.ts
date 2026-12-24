import { describe, expect, it } from 'vitest';
import { z as zod } from 'zod';
import { listDisplaySchema, boardDisplaySchema, readBoardDisplay, readListDisplay } from '@werft/contracts';
import { z } from './searchSchema.js';

/** F13: the router's small schema behaves like zod for the subset it uses; display reading like the zod schemas */
describe('searchSchema = zod (subset)', () => {
  const ours = z.object({ a: z.string().optional(), b: z.string().regex(/^\d{4}$/).optional().catch(undefined), c: z.enum(['x', 'y']).optional().catch(undefined), d: z.literal('1').optional().catch(undefined), e: z.string().max(3).optional().catch(undefined), f: z.string().uuid().optional().catch(undefined) });
  const theirs = zod.object({ a: zod.string().optional(), b: zod.string().regex(/^\d{4}$/).optional().catch(undefined), c: zod.enum(['x', 'y']).optional().catch(undefined), d: zod.literal('1').optional().catch(undefined), e: zod.string().max(3).optional().catch(undefined), f: zod.string().uuid().optional().catch(undefined) });
  const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  it.each([
    {},
    { a: 'x', b: '2026', c: 'y', d: '1', e: 'abc', f: '0b6c3f0e-5f0b-4a7e-9a39-1d2c3b4a5f60' },
    { b: '26', c: 'z', d: '2', e: 'abcd', f: 'nope', extra: 1 },
    { f: '00000000-0000-0000-0000-000000000000' },
  ])('%j', (input) => expect(ours.parse(input)).toEqual(strip(theirs.parse(input) as Record<string, unknown>)));
  it('throws like zod without catch', () => {
    expect(() => ours.parse({ a: 5 })).toThrow();
    expect(() => theirs.parse({ a: 5 })).toThrow();
  });
});

describe('readListDisplay/readBoardDisplay = zod schemas', () => {
  const lists = [
    { density: 'compact', wrap: true, props: ['due'] },
    { density: 'compact', wrap: true, props: ['due'], heading: 'icon', rowColor: 'status', tint: false, status: 'none', junk: 1 },
    { density: 'tight', wrap: true, props: [] },
    { density: 'compact', wrap: 'yes', props: [] },
    { density: 'compact', wrap: true, props: ['due', 'due', 'due', 'due', 'due', 'due', 'due'] },
    { density: 'compact', wrap: true, props: ['nope'] },
    null,
    'x',
  ];
  it.each(lists)('list %j', (raw) => {
    const z1 = listDisplaySchema.safeParse(raw);
    expect(readListDisplay(raw)).toEqual(z1.success ? z1.data : null);
  });
  const boards = [{ mode: 'visual', props: ['cover'] }, { mode: 'visual', props: [], colorMode: 'icon', status: 'both', x: 1 }, { mode: 'big', props: [] }, { mode: 'normal', props: [], status: 'none' }];
  it.each(boards)('board %j', (raw) => {
    const z1 = boardDisplaySchema.safeParse(raw);
    expect(readBoardDisplay(raw)).toEqual(z1.success ? z1.data : null);
  });
});
