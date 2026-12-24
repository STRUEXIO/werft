import { TextColorMark, TEXT_COLORS, textColor } from './textColorSchema.js';
import { TextHighlightMark, TEXT_HIGHLIGHTS, textHighlightColor } from './textHighlightSchema.js';
import { CalloutNode, CALLOUTS, calloutKind } from './calloutSchema.js';
/*
 * Schema der Dokumente für den Server (Paket P12). MUSS zu `apps/web/src/features/docs/extensions.ts` passen
 * (gleiche Knoten, Marken und Attribute) – sonst gehen beim Speichern Inhalte verloren. Der Test
 * `docs.test.ts` „Schema“ prüft jeden Knotentyp einmal.
 *
 * Daraus entstehen beim Speichern HTML (Versionen, Export), reiner Text (Suche, Vergleich), Markdown und Word.
 */
import { getSchema, Mark, mergeAttributes, Node, type Extensions, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableCell as PmTableCell, TableHeader as PmTableHeader, TableKit } from '@tiptap/extension-table';
import { DocImage, DocVideo, mediaDisplay } from './mediaSchema.js';
import { renderToHTMLString } from '@tiptap/static-renderer/pm/html-string';
import { prosemirrorJSONToYDoc, yXmlFragmentToProseMirrorRootNode, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';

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

/** Kommentar-Markierung: die Textstelle trägt die Thread-ID (Kommentare selbst liegen in `doc_comment`) */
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
const WerftCell = PmTableCell.extend({ addAttributes() { return { ...this.parent?.(), ...highlight }; } });
const WerftHeader = PmTableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...highlight }; } });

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

/**
 * ADR 0136: Verweis auf eine andere Notiz über ihre stabile ID (nicht über eine kopierte Adresse). Gespeichert wird nur
 * die ID – nie der Titel (der könnte aus einem vertraulichen Bereich stammen). Titel und Zustand (verschoben, im
 * Papierkorb, nicht verfügbar) zeigt jede Ansicht mit den Rechten der betrachtenden Person.
 */
export const PAGE_LINK_FALLBACK = 'Verweis auf eine Notiz';
export const PAGE_LINK_GONE = 'nicht verfügbare Notiz';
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

export const docExtensions: Extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    undoRedo: false,
    link: { autolink: true, openOnClick: false, defaultProtocol: 'https', HTMLAttributes: { rel: 'noopener noreferrer nofollow' } },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  // ADR 0128: gespeichertes HTML trägt den scrollenden Rahmen wie der Editor
  TableKit.configure({ table: { resizable: false, renderWrapper: true, cellMinWidth: 90 }, tableCell: false, tableHeader: false }),
  WerftCell,
  WerftHeader,
  DocImage,
  DocVideo,
  TextColorMark,
  TextHighlightMark,
  CalloutNode,
  CommentMark,
  AnchorMark,
  EmbedNode,
  PageLinkNode,
];
export const docSchema = getSchema(docExtensions);

/** Feld im Y.Doc (Standard der Tiptap-Erweiterung „Collaboration“) */
export const FRAGMENT = 'default';

/** Erlaubte Ziele: Web, Mail, Telefon und Werft-interne Pfade; Bilder nur aus den Dokument-Bildern (keine fremden Server) */
const safeHref = (h: unknown) => typeof h === 'string' && /^(https?:\/\/|mailto:|tel:|\/(?!\/))/i.test(h.trim());
const safeSrc = (s: unknown) => typeof s === 'string' && /^\/api\/doc-assets\/[0-9a-f-]{36}$/.test(s);

/** Unsichere Links und Bildquellen entfernen (ein Browser kann beliebige Yjs-Änderungen schicken) */
export function sanitize(node: JSONContent): JSONContent {
  const out: JSONContent = { ...node };
  if (node.type === 'werftCallout') out.attrs = { kind: calloutKind(node.attrs?.kind) };
  if (node.type === 'image' || node.type === 'video') {
    if (!safeSrc(node.attrs?.src)) return { type: 'paragraph' };
    out.attrs = { src: node.attrs!.src, alt: typeof node.attrs?.alt === 'string' ? node.attrs.alt : null,
      title: typeof node.attrs?.title === 'string' ? node.attrs.title : null, display: mediaDisplay(node.attrs?.display) };
  }
  // ADR 0129: Einbettungen nur mit bekannter Art und UUID-Verweis (Budget ohne Verweis)
  if (node.type === 'werftEmbed') {
    const a = node.attrs ?? {};
    const ok = typeof a.kind === 'string' && a.kind in EMBED_LABEL && (a.kind === 'budget' ? !a.ref : typeof a.ref === 'string' && /^[0-9a-f-]{36}$/.test(a.ref)) && (a.filter === 'open' || a.filter === 'all');
    const status = a.kind === 'tasks' && typeof a.status === 'string' && /^[0-9a-f-]{36}$/.test(a.status) ? a.status : null;
    return ok ? { type: 'werftEmbed', attrs: { kind: a.kind, ref: a.kind === 'budget' ? null : a.ref, filter: a.filter, status } } : { type: 'paragraph' };
  }
  // ADR 0136: Seitenverweis nur mit UUID
  if (node.type === 'werftPageLink') {
    const id = node.attrs?.pageId;
    return typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? { type: 'werftPageLink', attrs: { pageId: id } } : { type: 'text', text: PAGE_LINK_FALLBACK };
  }
  if (node.marks) out.marks = node.marks.filter((m) => (m.type !== 'link' || safeHref(m.attrs?.href)) && (m.type !== 'textColor' || textColor(m.attrs?.color))).map((m) => m.type === 'textHighlight' ? { type: m.type, attrs: { color: textHighlightColor(m.attrs?.color) } } : m.type === 'textColor' ? { type: m.type, attrs: { color: textColor(m.attrs?.color) } } : m);
  if (node.content) out.content = node.content.map(sanitize);
  return out;
}

const EMPTY: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/**
 * Y.Doc → PM-JSON nach dem Schema. Leere oder (von einem fremden Browser) kaputte Strukturen führen nie zum
 * Fehler: leer wird ein leerer Absatz, Ungültiges wird auf seinen Text zurückgeführt.
 */
export function docToJson(doc: Y.Doc): JSONContent {
  const frag = doc.getXmlFragment(FRAGMENT);
  if (!frag.length) return EMPTY;
  try {
    return sanitize(yXmlFragmentToProseMirrorRootNode(frag, docSchema).toJSON() as JSONContent);
  } catch {
    const lines = jsonToText(yXmlFragmentToProsemirrorJSON(frag) as JSONContent).split('\n');
    return { type: 'doc', content: lines.map((t) => (t ? { type: 'paragraph', content: [{ type: 'text', text: t }] } : { type: 'paragraph' })) };
  }
}

export const jsonToHtml = (json: JSONContent) => renderToHTMLString({ extensions: docExtensions, content: json });

/** ADR 0129: Einbettungen durch Inhalt ersetzen – eingefroren mit Stand (Export) oder als Hinweis (ohne Auflöser) */
export async function freezeEmbeds(json: JSONContent, resolve?: (a: { kind: string; ref: string | null; filter: 'open' | 'all'; status?: string | null }) => Promise<JSONContent[] | null>): Promise<JSONContent> {
  const walk = async (n: JSONContent): Promise<JSONContent[]> => {
    if (n.type === 'werftEmbed') {
      const a = n.attrs as { kind: string; ref: string | null; filter: 'open' | 'all'; status?: string | null };
      const frozen = resolve ? await resolve(a).catch(() => null) : null;
      return frozen ?? [{ type: 'paragraph', content: [{ type: 'text', text: embedPlaceholder(a.kind), marks: [{ type: 'italic' }] }] }];
    }
    if (!n.content) return [n];
    const content: JSONContent[] = [];
    for (const c of n.content) content.push(...(await walk(c)));
    return [{ ...n, content }];
  };
  return (await walk(json))[0]!;
}
const withoutEmbeds = (json: JSONContent): JSONContent =>
  json.type === 'werftEmbed'
    ? { type: 'paragraph', content: [{ type: 'text', text: embedPlaceholder(String(json.attrs?.kind)) }] }
    : json.content
      ? { ...json, content: json.content.map(withoutEmbeds) }
      : json;

/** ADR 0136: alle Seitenverweise eines Inhalts (für Rückverweise) */
export function pageRefsOf(json: JSONContent): string[] {
  const out = new Set<string>();
  const walk = (n: JSONContent) => {
    if (n.type === 'werftPageLink' && typeof n.attrs?.pageId === 'string') out.add(n.attrs.pageId);
    (n.content ?? []).forEach(walk);
  };
  walk(json);
  return [...out];
}

/**
 * ADR 0136: Seitenverweise für Ausgaben (Markdown, Word, HTML, Paket) auflösen – mit den Rechten der ausführenden
 * Person: sichtbar → Titel als Link (`href`), sonst ein neutraler Hinweis ohne Titel.
 */
export function resolvePageLinks(json: JSONContent, resolve: (pageId: string) => { title: string; href: string | null } | null): JSONContent {
  const walk = (n: JSONContent): JSONContent => {
    if (n.type === 'werftPageLink') {
      const r = resolve(String(n.attrs?.pageId));
      if (!r) return { type: 'text', text: PAGE_LINK_GONE, marks: [{ type: 'italic' }] };
      return { type: 'text', text: r.title || 'Seite', ...(r.href ? { marks: [{ type: 'link', attrs: { href: r.href } }] } : {}) };
    }
    return n.content ? { ...n, content: n.content.map(walk) } : n;
  };
  return walk(json);
}

/** Reiner Text: Absätze und Listenpunkte je Zeile (Suche, Vergleich von Versionen) */
export function jsonToText(json: JSONContent): string {
  const lines: string[] = [];
  const inline = (n: JSONContent): string => (n.type === 'text' ? (n.text ?? '') : n.type === 'hardBreak' ? '\n' : (n.content ?? []).map(inline).join(''));
  const walk = (n: JSONContent) => {
    if (['paragraph', 'heading', 'codeBlock'].includes(n.type ?? '')) lines.push(inline(n));
    else if (n.type === 'tableRow') lines.push((n.content ?? []).map((c) => (c.content ?? []).map(inline).join(' ')).join(' | '));
    else (n.content ?? []).forEach(walk);
  };
  walk(json);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Gespeicherter Yjs-Zustand → PM-JSON (Export) */
export function stateToJson(state: Uint8Array | null): JSONContent {
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, state);
  try {
    return docToJson(doc);
  } finally {
    doc.destroy();
  }
}

/** Leeres Dokument als Yjs-Zustand */
export function emptyState(): Uint8Array {
  return Y.encodeStateAsUpdate(new Y.Doc());
}

/** PM-JSON → Yjs-Zustand (z. B. für Tests oder Vorlagen) */
export function jsonToState(json: JSONContent): Uint8Array {
  return Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(docSchema, json, FRAGMENT));
}

/* ---------- Markdown ---------- */

function mdInline(nodes: JSONContent[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return '  \n';
      if (n.type !== 'text') return mdInline(n.content);
      let t = (n.text ?? '').replace(/([\\`*_[\]#])/g, '\\$1');
      // ProseMirror ordnet äußere Marken zuerst; beim Umhüllen von innen nach außen arbeiten.
      for (const m of [...(n.marks ?? [])].reverse()) {
        if (m.type === 'bold') t = `**${t}**`;
        else if (m.type === 'italic') t = `*${t}*`;
        else if (m.type === 'strike') t = `~~${t}~~`;
        else if (m.type === 'code') t = `\`${n.text ?? ''}\``;
        else if (m.type === 'link') t = `[${t}](${m.attrs?.href})`;
        else if (m.type === 'textColor') {
          const color = textColor(m.attrs?.color);
          if (color) t = `<span data-text-color="${color}" style="color:${TEXT_COLORS[color]}">${t}</span>`;
        }
        else if (m.type === 'textHighlight') {
          const color = textHighlightColor(m.attrs?.color);
          t = `<mark data-highlight-color="${color}" style="background-color:${TEXT_HIGHLIGHTS[color]};color:#18181b">${t}</mark>`;
        }
      }
      return t;
    })
    .join('');
}

export function jsonToMarkdown(input: JSONContent, title: string): string {
  const json = withoutEmbeds(input);
  const out: string[] = [`# ${title}`, ''];
  const block = (n: JSONContent, indent = ''): void => {
    switch (n.type) {
      case 'heading':
        out.push(`${'#'.repeat(Math.min(6, (n.attrs?.level ?? 1) + 1))} ${mdInline(n.content)}`, '');
        return;
      case 'paragraph':
        out.push(indent + mdInline(n.content), ...(indent ? [] : ['']));
        return;
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        (n.content ?? []).forEach((item, i) => {
          const marker = n.type === 'orderedList' ? `${i + 1}.` : n.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}]` : '-';
          const [first, ...rest] = item.content ?? [];
          out.push(`${indent}${marker} ${first ? mdInline(first.content) : ''}`);
          rest.forEach((c) => block(c, indent + '  '));
        });
        if (!indent) out.push('');
        return;
      case 'blockquote':
        (n.content ?? []).forEach((c) => out.push(`> ${mdInline(c.content)}`));
        out.push('');
        return;
      case 'werftCallout': {
        const start = out.length;
        (n.content ?? []).forEach((c) => block(c));
        const contents = out.splice(start);
        out.push(`> **${CALLOUTS[calloutKind(n.attrs?.kind)].label}**`, '>', ...contents.map((line) => `> ${line}`), '');
        return;
      }
      case 'codeBlock':
        out.push('```' + (n.attrs?.language ?? ''), (n.content ?? []).map((c) => c.text ?? '').join(''), '```', '');
        return;
      case 'horizontalRule':
        out.push('---', '');
        return;
      case 'image':
        out.push(`![${n.attrs?.alt ?? ''}](${n.attrs?.src})`, '');
        return;
      case 'video':
        out.push(`[Video: ${String(n.attrs?.alt || 'Video').replace(/[\[\]\\]/g, '\\$&')}](${n.attrs?.src})`, '');
        return;
      case 'table': {
        const rows = (n.content ?? []).map((r) => (r.content ?? []).map((c) => (c.content ?? []).map((p) => mdInline(p.content)).join(' ').replace(/\|/g, '\\|')));
        if (!rows.length) return;
        const width = Math.max(...rows.map((r) => r.length));
        const pad = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill('')].join(' | ')} |`;
        out.push(pad(rows[0]!), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(pad), '');
        return;
      }
      default:
        (n.content ?? []).forEach((c) => block(c, indent));
    }
  };
  (json.content ?? []).forEach((n) => block(n));
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/* ---------- Word (.docx) ---------- */

function runs(nodes: JSONContent[] = [], base: { bold?: boolean; italics?: boolean } = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const n of nodes) {
    if (n.type === 'hardBreak') {
      out.push(new TextRun({ text: '', break: 1 }));
      continue;
    }
    if (n.type !== 'text') {
      out.push(...runs(n.content, base));
      continue;
    }
    const marks = new Set((n.marks ?? []).map((m) => m.type));
    const link = n.marks?.find((m) => m.type === 'link')?.attrs?.href as string | undefined;
    const ink = textColor(n.marks?.find((m) => m.type === 'textColor')?.attrs?.color);
    const run = new TextRun({
      text: n.text ?? '',
      bold: base.bold || marks.has('bold'),
      italics: base.italics || marks.has('italic'),
      strike: marks.has('strike'),
      font: marks.has('code') ? 'Consolas' : undefined,
      style: link ? 'Hyperlink' : undefined,
      ...(marks.has('textHighlight') ? { shading: { fill: TEXT_HIGHLIGHTS[textHighlightColor(n.marks?.find((m) => m.type === 'textHighlight')?.attrs?.color)].slice(1) }, color: '18181b' } : {}),
      ...(ink ? { color: TEXT_COLORS[ink].slice(1) } : {}),
    });
    out.push(link && /^https?:|^mailto:/i.test(link) ? new ExternalHyperlink({ link, children: [run] }) : run);
  }
  return out;
}

/** Bildmaße aus dem Kopf von PNG, GIF und JPEG (für Word – sonst würden Bilder verzerrt) */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];

/** 0.309: corporate design of an export – colour, logo (png/jpeg only) and the line in the footer */
export interface DocBrand {
  color: string;
  logo: { data: Buffer; type: 'png' | 'jpg' } | null;
  footer: string;
}

/** Brand logo from a data URI (png/jpeg; webp cannot go into Word) */
export function brandLogo(uri: string | null | undefined): DocBrand['logo'] {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(uri ?? '');
  return m ? { data: Buffer.from(m[2]!, 'base64'), type: m[1] === 'png' ? 'png' : 'jpg' } : null;
}

export async function jsonToDocx(input: JSONContent, title: string, loadImage: (src: string) => Promise<{ data: Buffer; type: 'png' | 'jpg' | 'gif' } | null>, baseUrl?: string, brand?: DocBrand): Promise<Buffer> {
  const json = withoutEmbeds(input);
  const children: (Paragraph | Table)[] = [new Paragraph({ text: title, heading: HeadingLevel.TITLE })];
  const block = async (n: JSONContent, level = 0, list?: { kind: 'bullet' | 'number' }): Promise<void> => {
    switch (n.type) {
      case 'heading':
        children.push(new Paragraph({ children: runs(n.content), heading: HEADINGS[Math.min(2, (n.attrs?.level ?? 1) - 1)] }));
        return;
      case 'paragraph':
        children.push(new Paragraph({ children: runs(n.content), ...(list ? (list.kind === 'bullet' ? { bullet: { level } } : { numbering: { reference: 'werft-num', level } }) : {}) }));
        return;
      case 'bulletList':
      case 'orderedList':
        for (const item of n.content ?? []) {
          const [first, ...rest] = item.content ?? [];
          if (first) await block(first, level, { kind: n.type === 'bulletList' ? 'bullet' : 'number' });
          for (const c of rest) await block(c, level + 1);
        }
        return;
      case 'taskList':
        for (const item of n.content ?? []) {
          const [first, ...rest] = item.content ?? [];
          children.push(new Paragraph({ children: [new TextRun(item.attrs?.checked ? '☑ ' : '☐ '), ...runs(first?.content)], indent: { left: 360 * (level + 1) } }));
          for (const c of rest) await block(c, level + 1);
        }
        return;
      case 'blockquote':
        for (const c of n.content ?? []) children.push(new Paragraph({ children: runs(c.content, { italics: true }), indent: { left: 567 } }));
        return;
      case 'werftCallout': {
        const type = CALLOUTS[calloutKind(n.attrs?.kind)];
        const start = children.length;
        for (const c of n.content ?? []) await block(c, level);
        const contents = children.splice(start);
        const border = { style: BorderStyle.SINGLE, size: 6, color: type.color.slice(1) };
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: [new TableCell({
          shading: { fill: type.background.slice(1) },
          borders: { top: border, bottom: border, left: border, right: border },
          margins: { top: 120, bottom: 120, left: 180, right: 180 },
          children: [new Paragraph({ children: [new TextRun({ text: type.label, bold: true, color: type.color.slice(1) })] }), ...contents],
        })] })] }));
        return;
      }
      case 'codeBlock':
        for (const line of (n.content ?? []).map((c) => c.text ?? '').join('').split('\n')) children.push(new Paragraph({ children: [new TextRun({ text: line, font: 'Consolas' })] }));
        return;
      case 'horizontalRule':
        children.push(new Paragraph({ text: '———', alignment: AlignmentType.CENTER }));
        return;
      case 'video':
        children.push(new Paragraph({ children: [new ExternalHyperlink({ link: baseUrl ? new URL(String(n.attrs?.src ?? ''), baseUrl).href : String(n.attrs?.src ?? ''), children: [new TextRun({ text: `Video: ${n.attrs?.alt || 'Video'}`, style: 'Hyperlink' })] })] }));
        return;
      case 'image': {
        const img = await loadImage(String(n.attrs?.src ?? '')).catch(() => null);
        if (img) {
          const size = imageSize(img.data) ?? { width: 480, height: 320 };
          const scale = Math.min(1, 600 / size.width);
          children.push(new Paragraph({ children: [new ImageRun({ type: img.type, data: img.data, transformation: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) } })] }));
        }
        return;
      }
      case 'table': {
        const rows: TableRow[] = [];
        for (const row of n.content ?? []) {
          const cells: TableCell[] = [];
          for (const cell of row.content ?? []) {
            const start = children.length;
            for (const content of cell.content ?? []) {
              if (cell.type === 'tableHeader' && content.type === 'paragraph') children.push(new Paragraph({ children: runs(content.content, { bold: true }) }));
              else await block(content, level);
            }
            cells.push(new TableCell({ children: children.splice(start) }));
          }
          rows.push(new TableRow({ children: cells }));
        }
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }));
        return;
      }
      default:
        for (const c of n.content ?? []) await block(c, level, list);
    }
  };
  for (const n of json.content ?? []) await block(n);
  const color = brand && /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color.slice(1).toUpperCase() : null;
  const logoSize = brand?.logo ? imageSize(brand.logo.data) : null;
  const header = brand?.logo && logoSize
    ? new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new ImageRun({ type: brand.logo.type, data: brand.logo.data, transformation: { width: Math.round(logoSize.width * Math.min(1, 40 / logoSize.height, 180 / logoSize.width)), height: Math.round(logoSize.height * Math.min(1, 40 / logoSize.height, 180 / logoSize.width)) } })] })] })
    : undefined;
  const footer = brand
    ? new Footer({ children: [new Paragraph({ children: [new TextRun({ text: `${brand.footer} · `, size: 16, color: '71717A' }), new TextRun({ children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], size: 16, color: '71717A' })] })] })
    : undefined;
  const doc = new Document({
    creator: 'Werft',
    title,
    // 0.309: own sizes with the brand colour (overriding a default style replaces its size/weight too)
    ...(color
      ? {
          styles: {
            default: {
              document: { run: { font: 'Arial', size: 22 }, paragraph: { spacing: { after: 120 } } },
              title: { run: { color, size: 40, bold: true }, paragraph: { spacing: { after: 240 } } },
              heading1: { run: { color, size: 32, bold: true }, paragraph: { spacing: { before: 360, after: 120 } } },
              heading2: { run: { color, size: 28, bold: true }, paragraph: { spacing: { before: 280, after: 100 } } },
              heading3: { run: { color, size: 24, bold: true }, paragraph: { spacing: { before: 200, after: 80 } } },
            },
          },
        }
      : {}),
    numbering: {
      config: [
        {
          reference: 'werft-num',
          levels: [0, 1, 2, 3].map((level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } } })),
        },
      ],
    },
    sections: [{ ...(header ? { headers: { default: header } } : {}), ...(footer ? { footers: { default: footer } } : {}), children }],
  });
  return Packer.toBuffer(doc);
}
