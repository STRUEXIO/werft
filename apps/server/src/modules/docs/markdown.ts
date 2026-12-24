import type { JSONContent } from '@tiptap/core';
import { Lexer, type Token, type Tokens } from 'marked';

/**
 * 0.371.6: Markdown → note content. AI answers (assistant, summaries) are Markdown; saved as a note they keep their
 * headings, lists, tables, bold and links instead of showing „**“ and „|“. Plain text stays as before: paragraphs,
 * single line breaks as hard breaks, „- “ lines as a list. Unknown or raw HTML becomes plain text – never markup.
 */
export function markdownToJson(md: string): JSONContent {
  const content = blocks(new Lexer({ gfm: true }).lex(md.replace(/\r\n?/g, '\n')));
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

type Mark = { type: string; attrs?: Record<string, unknown> };

function textNodes(text: string, marks: Mark[]): JSONContent[] {
  const out: JSONContent[] = [];
  text.split('\n').forEach((part, i) => {
    if (i) out.push({ type: 'hardBreak' });
    if (part) out.push({ type: 'text', text: part, ...(marks.length ? { marks } : {}) });
  });
  return out;
}

function safeHref(href: string): string | null {
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}

function inline(tokens: Token[] | undefined, marks: Mark[] = []): JSONContent[] {
  const out: JSONContent[] = [];
  for (const tk of tokens ?? []) {
    switch (tk.type) {
      case 'strong':
        out.push(...inline((tk as Tokens.Strong).tokens, [...marks, { type: 'bold' }]));
        break;
      case 'em':
        out.push(...inline((tk as Tokens.Em).tokens, [...marks, { type: 'italic' }]));
        break;
      case 'del':
        out.push(...inline((tk as Tokens.Del).tokens, [...marks, { type: 'strike' }]));
        break;
      case 'codespan':
        // code excludes other marks in the editor
        out.push(...textNodes(unescape((tk as Tokens.Codespan).text), [{ type: 'code' }]));
        break;
      case 'link': {
        const l = tk as Tokens.Link;
        const href = safeHref(l.href);
        out.push(...inline(l.tokens, href ? [...marks, { type: 'link', attrs: { href } }] : marks));
        break;
      }
      case 'br':
        out.push({ type: 'hardBreak' });
        break;
      case 'text': {
        const x = tk as Tokens.Text;
        if (x.tokens?.length) out.push(...inline(x.tokens, marks));
        else out.push(...textNodes(unescape(x.text), marks));
        break;
      }
      default:
        // escape, html, image and anything else: its text, never markup
        out.push(...textNodes(unescape('text' in tk && typeof tk.text === 'string' ? tk.text : tk.raw), marks));
    }
  }
  return out;
}

function unescape(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function paragraph(tokens: Token[] | undefined): JSONContent {
  const c = inline(tokens);
  return c.length ? { type: 'paragraph', content: c } : { type: 'paragraph' };
}

function listItem(item: Tokens.ListItem, task: boolean): JSONContent {
  const inner: JSONContent[] = [];
  for (const tk of item.tokens) {
    if (tk.type === 'text') inner.push(paragraph((tk as Tokens.Text).tokens ?? [tk]));
    else if (tk.type === 'checkbox') continue;
    else inner.push(...blocks([tk]));
  }
  if (!inner.length || inner[0]!.type !== 'paragraph') inner.unshift({ type: 'paragraph' });
  return task ? { type: 'taskItem', attrs: { checked: !!item.checked }, content: inner } : { type: 'listItem', content: inner };
}

function cell(type: 'tableHeader' | 'tableCell', c: Tokens.TableCell): JSONContent {
  return { type, content: [paragraph(c.tokens)] };
}

function blocks(tokens: Token[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const tk of tokens) {
    switch (tk.type) {
      case 'space':
        break;
      case 'heading': {
        const h = tk as Tokens.Heading;
        out.push({ type: 'heading', attrs: { level: Math.min(3, Math.max(1, h.depth)) }, content: inline(h.tokens) });
        break;
      }
      case 'paragraph':
        out.push(paragraph((tk as Tokens.Paragraph).tokens));
        break;
      case 'list': {
        const l = tk as Tokens.List;
        const task = l.items.length > 0 && l.items.every((i) => i.task);
        const items = l.items.map((i) => listItem(i, task));
        out.push(task ? { type: 'taskList', content: items } : l.ordered ? { type: 'orderedList', attrs: { start: typeof l.start === 'number' ? l.start : 1 }, content: items } : { type: 'bulletList', content: items });
        break;
      }
      case 'table': {
        const tb = tk as Tokens.Table;
        const rows: JSONContent[] = [{ type: 'tableRow', content: tb.header.map((c) => cell('tableHeader', c)) }];
        for (const r of tb.rows) rows.push({ type: 'tableRow', content: tb.header.map((_h, i) => (r[i] ? cell('tableCell', r[i]) : { type: 'tableCell', content: [{ type: 'paragraph' }] })) });
        out.push({ type: 'table', content: rows });
        break;
      }
      case 'blockquote': {
        const inner = blocks((tk as Tokens.Blockquote).tokens);
        out.push({ type: 'blockquote', content: inner.length ? inner : [{ type: 'paragraph' }] });
        break;
      }
      case 'code': {
        const t = (tk as Tokens.Code).text;
        out.push(t ? { type: 'codeBlock', content: [{ type: 'text', text: t }] } : { type: 'codeBlock' });
        break;
      }
      case 'hr':
        out.push({ type: 'horizontalRule' });
        break;
      case 'text': {
        const x = tk as Tokens.Text;
        out.push(paragraph(x.tokens ?? [x]));
        break;
      }
      default: {
        // html and anything unknown: as plain text
        const raw = tk.raw.trim();
        if (raw) out.push({ type: 'paragraph', content: textNodes(raw, []) });
      }
    }
  }
  return out;
}
