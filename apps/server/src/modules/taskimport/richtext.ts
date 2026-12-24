/*
 * ADR 0273: HTML from another editor (KaBa descriptions and comments) → Werft's small task document format. Parsed with
 * Tiptap's schema, then reduced to what `validDescription` allows: paragraphs, headings 2–3, lists, task lists, quotes,
 * rules, code blocks, bold/italic/strike/code and checked links. Images, tables and unknown nodes keep their text only.
 */
import { generateJSON } from '@tiptap/html/server';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { descriptionFromText, descriptionLink, normalizeDescriptionLinks, validDescription, type DescriptionNode } from '@werft/domain';

type J = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: J[] };

const extensions = [StarterKit.configure({ link: { openOnClick: false } }), TaskList, TaskItem.configure({ nested: true })];
const MARKS = new Set(['bold', 'italic', 'strike', 'code', 'link']);

function textOf(n: J): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  return (n.content ?? []).map(textOf).join(n.type === 'paragraph' || n.type === 'heading' ? '' : '\n');
}

function inline(nodes: J[] | undefined, extraMark?: string): DescriptionNode[] {
  const out: DescriptionNode[] = [];
  for (const n of nodes ?? []) {
    if (n.type === 'text' && n.text) {
      const marks = (n.marks ?? [])
        .filter((m) => MARKS.has(m.type) && (m.type !== 'link' || descriptionLink(m.attrs?.href)))
        .map((m) => (m.type === 'link' ? { type: 'link', attrs: { href: String(m.attrs!.href) } } : { type: m.type }));
      if (extraMark && !marks.some((m) => m.type === extraMark)) marks.push({ type: extraMark });
      out.push({ type: 'text', text: n.text, ...(marks.length ? { marks: marks.slice(0, 6) as DescriptionNode['marks'] } : {}) });
    } else if (n.type === 'hardBreak') out.push({ type: 'hardBreak' });
    else if (n.content) out.push(...inline(n.content, extraMark));
  }
  return out;
}

const para = (content: DescriptionNode[]): DescriptionNode => ({ type: 'paragraph', ...(content.length ? { content } : {}) });

function blocks(nodes: J[] | undefined): DescriptionNode[] {
  const out: DescriptionNode[] = [];
  for (const n of nodes ?? []) {
    switch (n.type) {
      case 'paragraph':
        out.push(para(inline(n.content)));
        break;
      case 'heading': {
        const level = Number(n.attrs?.level ?? 2) <= 2 ? 2 : 3;
        const content = inline(n.content);
        out.push(content.length ? { type: 'heading', attrs: { level }, content } : para([]));
        break;
      }
      case 'bulletList':
      case 'orderedList': {
        const items = (n.content ?? []).filter((c) => c.type === 'listItem').map(item);
        if (!items.length) break;
        const start = Number(n.attrs?.start ?? 1);
        out.push({ type: n.type, ...(n.type === 'orderedList' && Number.isInteger(start) && start > 1 && start <= 100000 ? { attrs: { start } } : {}), content: items });
        break;
      }
      case 'taskList': {
        const items = (n.content ?? []).filter((c) => c.type === 'taskItem').map((c) => ({ ...item(c), type: 'taskItem', attrs: { checked: c.attrs?.checked === true } }));
        if (items.length) out.push({ type: 'taskList', content: items });
        break;
      }
      case 'blockquote': {
        const inner = blocks(n.content);
        if (inner.length) out.push({ type: 'blockquote', content: inner });
        break;
      }
      case 'horizontalRule':
        out.push({ type: 'horizontalRule' });
        break;
      case 'codeBlock': {
        const text = textOf(n);
        out.push({ type: 'codeBlock', ...(text ? { content: [{ type: 'text', text }] } : {}) });
        break;
      }
      default: {
        // tables, images, unknown blocks: keep readable text
        const text = textOf(n).trim();
        if (text) for (const line of text.split('\n')) out.push(para(line.trim() ? [{ type: 'text', text: line.trim() }] : []));
      }
    }
  }
  return out;
}

function item(n: J): DescriptionNode {
  const content = blocks(n.content);
  if (content[0]?.type !== 'paragraph') content.unshift(para([]));
  return { type: 'listItem', content };
}

/** null for empty input; never throws – falls back to plain text */
export function htmlToDescription(html: string | null | undefined): DescriptionNode | null {
  if (!html?.trim()) return null;
  const cleaned = html.replace(/<(script|style|iframe|object|embed|form)\b[\s\S]*?<\/\1>/gi, '').replace(/<(script|iframe|object|embed)\b[^>]*>/gi, '');
  let doc: DescriptionNode | null = null;
  try {
    const json = generateJSON(cleaned, extensions) as J;
    const content = blocks(json.content);
    // trailing empty paragraphs carry nothing
    while (content.length && content.at(-1)!.type === 'paragraph' && !content.at(-1)!.content) content.pop();
    doc = content.length ? normalizeDescriptionLinks({ type: 'doc', content }) : null;
  } catch {
    doc = null;
  }
  if (doc && validDescription(doc)) return doc;
  const text = cleaned.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
  if (!text) return null;
  const plain = descriptionFromText(text.slice(0, 90_000));
  return validDescription(plain) ? plain : null;
}
