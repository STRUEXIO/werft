import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AgentMarkdown } from './AgentMarkdown.js';

it('renders structured drafts without exposing formatting delimiters', () => {
  const html = renderToStaticMarkup(<AgentMarkdown body={'## Proposal\n\n- **First**\n- *Second*\n\n1. Review'} />);
  expect(html).toContain('<strong>First</strong>');
  expect(html).toContain('<em>Second</em>');
  expect(html).toContain('<ol');
  expect(html).toContain('<ul');
  expect(html).not.toContain('##');
});

it('keeps HTML, links and remote images inert and preserves code', () => {
  const html = renderToStaticMarkup(<AgentMarkdown body={'<img src="x">\n\n![logo](https://example.org/a) [visit](https://example.org)\n\n`**literal**`'} />);
  expect(html).not.toMatch(/<(img|a)\b/);
  expect(html).toContain('<code>**literal**</code>');
});
