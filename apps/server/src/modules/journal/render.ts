import { descriptionImageId, descriptionLink, type DescriptionNode } from '@werft/domain';

/** Masks text for HTML/XML; control characters are omitted. */
export const xml = (s: unknown) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export interface RichOptions {
  /** Display name of a mention */
  name: (id: string) => string;
  /** Image (attachment ID) → finished HTML or '' */
  image: (attachmentId: string | null) => string;
  /** Checked address → destination of the link; zero = text only */
  href: (href: string) => string | null;
  /** Additional attributes to links */
  linkAttrs?: string;
}

/**
 * Journal text (task format) as HTML – common for export and public journal link (ADR 0214).Only the known,
 * small document format; each text is masked, unknown nodes become neutral blocks.
 */
export function richHtml(n: DescriptionNode, o: RichOptions): string {
  let inner = (n.content ?? []).map(x => richHtml(x, o)).join('');
  if (n.type === 'text') {
    inner = xml(n.text);
    for (const m of n.marks ?? []) {
      if (m.type === 'link') {
        const target = descriptionLink(m.attrs?.href) ? o.href(String(m.attrs!.href)) : null;
        if (target) inner = `<a href="${xml(target)}"${o.linkAttrs ?? ''}>${inner}</a>`;
      } else {
        const tag = ({ bold: 'strong', italic: 'em', strike: 's', code: 'code' } as Record<string, string>)[m.type];
        if (tag) inner = `<${tag}>${inner}</${tag}>`;
      }
    }
    return inner;
  }
  if (n.type === 'mention') return xml(o.name(String(n.attrs?.id)));
  if (n.type === 'image') return o.image(descriptionImageId(n.attrs?.src));
  if (n.type === 'hardBreak') return '<br />';
  if (n.type === 'horizontalRule') return '<hr />';
  if (n.type === 'codeBlock') return `<pre><code>${inner}</code></pre>`;
  const tag = ({ doc: 'div', paragraph: 'p', heading: 'h3', blockquote: 'blockquote', bulletList: 'ul', orderedList: 'ol', taskList: 'ul', listItem: 'li', taskItem: 'li' } as Record<string, string>)[n.type] ?? 'div';
  return `<${tag}>${n.type === 'taskItem' ? n.attrs?.checked ? '☑ ' : '☐ ' : ''}${inner}</${tag}>`;
}
