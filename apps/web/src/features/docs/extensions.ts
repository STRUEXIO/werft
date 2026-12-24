import { TextColorMark } from './textColorSchema.js';
import { TextHighlightMark } from './textHighlightSchema.js';
import { CalloutNode } from './calloutSchema.js';
/*
 * Schema of the pages in the browser (package P12). must to `apps/server/src/modules/docs/richtext.ts` fit
 * (same nodes, brands and attributes) – the server generates from it HTMLText, Markdown and Word.
 */
import { getHTMLFromFragment, getSchema, Mark, mergeAttributes, Node, type Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table';
import { DocImage, DocVideo, mediaParseRules } from './mediaSchema.js';
import { Placeholder } from '@tiptap/extensions';
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';

/**
 * 0.292 (ADR 0298): Jump mark at a text passage – invisible, `id="m-…"`so that the left ()`…#m-…` Jump there. A
 * distinct feature (not the link) to keep the brand and text together when writing together.
 */
export const AnchorMark = Mark.create({
  name: 'anchor',
  inclusive: false,
  excludes: '',
  addAttributes() {
    return { id: { default: null, parseHTML: (el) => el.getAttribute('data-anchor'), renderHTML: (a) => (a.id ? { 'data-anchor': a.id, id: `m-${a.id}` } : {}) } };
  },
  parseHTML() {
    return [{ tag: 'span[data-anchor]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'werft-anchor' }), 0];
  },
});

/** Comment marking: the text section bears the thread ID (comments themselves are on the server) */
export const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  addAttributes() {
    return { threadId: { default: null, parseHTML: (el) => el.getAttribute('data-thread-id'), renderHTML: (a) => ({ 'data-thread-id': a.threadId }) } };
  },
  parseHTML() {
    return [{ tag: 'span[data-thread-id]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'werft-comment' }), 0];
  },
});

/**
 * ADR 0128 (check 0.111 U05): quiet highlighting of a cell – a feature, not a free color. alignment (`align`)
 * and column widths (`colwidth`) brings the table extension itself.
 */
const highlight = {
  highlight: {
    default: false,
    parseHTML: (el: HTMLElement) => el.hasAttribute('data-highlight'),
    renderHTML: (a: Record<string, unknown>) => (a.highlight ? { 'data-highlight': '' } : {}),
  },
};
const WerftCell = TableCell.extend({ addAttributes() { return { ...this.parent?.(), ...highlight }; } });
const WerftHeader = TableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...highlight }; } });

/**
 * ADR 0129 (check 0.111 U05): Living embedding (task list, date, budget, file) The page only stores type,
 * reference and filters – never titles or sums.
 */
export const EMBED_LABEL: Record<string, string> = { tasks: 'Aufgabenliste', event: 'Termin', budget: 'Budget', file: 'Datei' };
export const embedPlaceholder = (kind: string) => `Eingebetteter Inhalt (${EMBED_LABEL[kind] ?? 'Werft'}) – nur in Werft für Berechtigte sichtbar`;
export const EmbedNode = Node.create({
  name: 'werftEmbed',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      kind: { default: 'tasks', parseHTML: (el) => el.getAttribute('data-kind'), renderHTML: (a) => ({ 'data-kind': a.kind }) },
      ref: { default: null, parseHTML: (el) => el.getAttribute('data-ref'), renderHTML: (a) => (a.ref ? { 'data-ref': a.ref } : {}) },
      filter: { default: 'open', parseHTML: (el) => el.getAttribute('data-filter') ?? 'open', renderHTML: (a) => ({ 'data-filter': a.filter }) },
      // ADR 0229: Task list with only one column (status), e.g. “Next session”
      status: { default: null, parseHTML: (el) => el.getAttribute('data-status'), renderHTML: (a) => (a.status ? { 'data-status': a.status } : {}) },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-werft-embed]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-werft-embed': '' }), embedPlaceholder(String(node.attrs.kind))];
  },
});

/** ADR 0136: reference to a note about their stable ID (title and state shows the view with its own rights) */
export const PAGE_LINK_FALLBACK = 'Verweis auf eine Notiz';
export const PageLinkNode = Node.create({
  name: 'werftPageLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { pageId: { default: null, parseHTML: (el) => el.getAttribute('data-page-id'), renderHTML: (a) => (a.pageId ? { 'data-page-id': a.pageId } : {}) } };
  },
  parseHTML() {
    return [{ tag: 'span[data-werft-page]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-werft-page': '' }), PAGE_LINK_FALLBACK];
  },
});

/** Images only from the page images of this server (the server removes others) */

export const docExtensions = (placeholder?: string): Extensions => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    // When writing together, Yjs makes “undo” (only own changes)
    undoRedo: false,
    link: {
      autolink: true,
      openOnClick: false,
      defaultProtocol: 'https',
      HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      isAllowedUri: (url, ctx) => /^\/(?!\/)/.test(url) || ctx.defaultValidate(url),
    },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  // ADR 0128: Column widths by drag (and by menu), table in a scrolling frame (`tableWrapper`)
  TableKit.configure({ table: { resizable: true, renderWrapper: true, cellMinWidth: 90 }, tableCell: false, tableHeader: false }),
  WerftCell,
  WerftHeader,
  DocImage.extend({
    parseHTML: () => mediaParseRules('image', true),
  }),
  DocVideo.extend({
    parseHTML: () => mediaParseRules('video', true),
  }),
  TextColorMark,
  TextHighlightMark,
  CalloutNode,
  CommentMark,
  AnchorMark,
  EmbedNode,
  PageLinkNode,
  ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
];

export const FRAGMENT = 'default';
let schemaCache: ReturnType<typeof getSchema> | null = null;
export const docSchema = () => (schemaCache ??= getSchema(docExtensions()));

/** Content of a Y.Doc as HTML (unreceived text after a new beginning) */
export function docHtml(doc: Y.Doc): string {
  try {
    const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FRAGMENT), docSchema());
    const html = getHTMLFromFragment(node.content, docSchema());
    return html.replace(/<[^>]*>/g, '').trim() || /<(img|video)\b/.test(html) ? html : '';
  } catch {
    return '';
  }
}
