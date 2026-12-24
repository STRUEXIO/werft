import { descriptionImageId, descriptionLink, type DescriptionNode } from '@werft/domain';

/** Maskiert Text für HTML/XML; Steuerzeichen entfallen. */
export const xml = (s: unknown) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export interface RichOptions {
  /** Anzeigename einer Erwähnung */
  name: (id: string) => string;
  /** Bild (Anhang-ID) → fertiges HTML oder '' */
  image: (attachmentId: string | null) => string;
  /** geprüfte Adresse → Ziel des Links; null = nur Text */
  href: (href: string) => string | null;
  /** zusätzliche Attribute an Links */
  linkAttrs?: string;
}

/**
 * Journaltext (Aufgabenformat) als HTML – gemeinsam für Export und öffentlichen Journal-Link (ADR 0214). Nur das
 * bekannte, kleine Dokumentformat; jeder Text wird maskiert, unbekannte Knoten werden zu neutralen Blöcken.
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
