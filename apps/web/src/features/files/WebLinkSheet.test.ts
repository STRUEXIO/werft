import { describe, expect, it } from 'vitest';

describe('links in the files (ADR 0306)', () => {
  it('adds https:// when missing and keeps only web addresses', async () => {
    const { normalizeLink, linkHost } = await import('./WebLinkSheet.js');
    expect(normalizeLink('verein.example/foerderung')).toBe('https://verein.example/foerderung');
    expect(normalizeLink(' http://www.example.org ')).toBe('http://www.example.org/');
    for (const bad of ['javascript:alert(1)', 'ftp://x.example.org', 'https://a:b@x.example.org', 'localhost', '']) expect(normalizeLink(bad)).toBeNull();
    expect(linkHost('https://www.verein.example/x')).toBe('verein.example');
  });
});
