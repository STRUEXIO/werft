import { TextColorMark } from './textColorSchema.js';
import { TextHighlightMark } from './textHighlightSchema.js';
import { CalloutNode } from './calloutSchema.js';
/*
 * Schema der Seiten im Browser (Paket P12). MUSS zu `apps/server/src/modules/docs/richtext.ts` passen (gleiche
 * Knoten, Marken und Attribute) – der Server erzeugt daraus HTML, Text, Markdown und Word.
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
 * 0.292 (ADR 0298): Sprungmarke an einer Textstelle – unsichtbar, `id="m-…"`, damit Links (`…#m-…`) dorthin springen.
 * Ein eigenes Merkmal (nicht der Link), damit Marke und Text beim gemeinsamen Schreiben zusammenbleiben.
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

/** Kommentar-Markierung: die Textstelle trägt die Thread-ID (Kommentare selbst liegen auf dem Server) */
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
 * ADR 0128 (Nachprüfung 0.111 U05): ruhige Hervorhebung einer Zelle – ein Merkmal, keine freie Farbe. Ausrichtung
 * (`align`) und Spaltenbreiten (`colwidth`) bringt die Tabellen-Erweiterung selbst mit.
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
 * ADR 0129 (Nachprüfung 0.111 U05): lebende Einbettung (Aufgabenliste, Termin, Budget, Datei). Die Seite speichert nur
 * Art, Verweis und Filter – nie Titel oder Summen. Ohne Werft-Ansicht (Export, Freigabe, Fassung) steht nur ein Hinweis.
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
      // ADR 0229: Aufgabenliste nur mit einer Spalte (Status), z. B. „Nächste Sitzung“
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

/** ADR 0136: Verweis auf eine Notiz über ihre stabile ID (Titel und Zustand zeigt die Ansicht mit eigenen Rechten) */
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

/** Bilder nur aus den Seiten-Bildern dieses Servers (der Server entfernt andere) */

export const docExtensions = (placeholder?: string): Extensions => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    // Beim gemeinsamen Schreiben macht Yjs „Rückgängig“ (nur eigene Änderungen)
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
  // ADR 0128: Spaltenbreiten per Ziehen (und per Menü), Tabelle in einem scrollenden Rahmen (`tableWrapper`)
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

/** Inhalt eines Y.Doc als HTML (nicht übernommener Text nach einem Neuanfang) */
export function docHtml(doc: Y.Doc): string {
  try {
    const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FRAGMENT), docSchema());
    const html = getHTMLFromFragment(node.content, docSchema());
    return html.replace(/<[^>]*>/g, '').trim() || /<(img|video)\b/.test(html) ? html : '';
  } catch {
    return '';
  }
}
