/** Kleines, transportables Dokumentformat für Aufgaben. Kein beliebiges HTML und keine externen Bilder. */
export interface DescriptionNode {
  type: string;
  text?: string;
  attrs?: Record<string, string | number | boolean | null>;
  marks?: { type: string; attrs?: Record<string, string | null> }[];
  content?: DescriptionNode[];
}
/** Einheitliche Linkattribute und Schlüsselreihenfolge: Entwürfe und jsonb vergleichen denselben Inhalt. */
export function serializeDescription(doc: DescriptionNode): string {
  return JSON.stringify(normalizeDescriptionLinks(doc), (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}
export const descriptionImageId = (src: unknown): string | null => typeof src === 'string' ? /^\/api\/(?:attachments|talk-attachments)\/([0-9a-f-]{36})\?inline=1$/i.exec(src)?.[1] ?? null : null;
export function descriptionLink(href: unknown): boolean {
  return typeof href === 'string' && href.length <= 2048 && !/[\u0000-\u0020\u007f]/.test(href) && (/^https?:\/\//i.test(href) || /^mailto:[^@]+@[^@]+$/i.test(href) || /^\/a\/[A-Z0-9]+-\d+$/.test(href));
}
/** E-Mail-/Office-Links tragen fremde Klassen, Ziele und rel-Werte. Nur die Adresse und ein
 * begrenzter Titel gehören zum Dokument; Darstellung und Öffnungsverhalten bestimmt Werft.
 * Unzulässige Adressen verlieren nur die Linkmarkierung, niemals ihren sichtbaren Text. */
export function normalizeDescriptionLinks(doc: DescriptionNode): DescriptionNode {
  return {
    ...doc,
    ...(doc.marks ? { marks: doc.marks.flatMap(mark => {
      if (mark.type !== 'link') return [mark];
      const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href.trim() : '';
      if (!descriptionLink(href)) return [];
      return [{ type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: typeof mark.attrs?.title === 'string' ? mark.attrs.title.slice(0, 500) : null } }];
    }) } : {}),
    ...(doc.content ? { content: doc.content.map(normalizeDescriptionLinks) } : {}),
  };
}
export function validDescription(value: unknown): value is DescriptionNode {
  let count = 0;
  const inline = ['text', 'hardBreak', 'mention'];
  const blocks = ['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'image', 'horizontalRule', 'codeBlock'];
  function check(v: unknown, depth: number): boolean {
    if (!v || typeof v !== 'object' || Array.isArray(v) || depth > 20 || ++count > 6000) return false;
    const n = v as DescriptionNode;
    if (Object.keys(n).some(k => !['type', 'text', 'attrs', 'marks', 'content'].includes(k))) return false;
    const a = n.attrs ?? {};
    if (typeof a !== 'object' || Array.isArray(a)) return false;
    const attrs: Record<string, string[]> = { heading: ['level'], orderedList: ['start', 'type'], taskItem: ['checked'], image: ['src', 'alt', 'title', 'width', 'height'], mention: ['id'], codeBlock: ['language'] };
    if (Object.keys(a).some(k => !(attrs[n.type] ?? []).includes(k))) return false;
    if (n.type === 'heading' && (typeof a.level !== 'number' || ![2, 3].includes(a.level))) return false;
    if (n.type === 'orderedList' && (a.start != null && (!Number.isInteger(a.start) || Number(a.start) < 1 || Number(a.start) > 100000))) return false;
    if (n.type === 'taskItem' && typeof a.checked !== 'boolean') return false;
    // Codeblock: nur reiner Text ohne Markierungen; Sprache optional und kurz
    if (n.type === 'codeBlock' && ((a.language != null && (typeof a.language !== 'string' || !/^[A-Za-z0-9+#._-]{1,40}$/.test(a.language))) || n.content?.some(c => c?.marks !== undefined))) return false;
    if (n.type === 'mention' && (typeof a.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(a.id))) return false;
    if (n.type === 'image' && (!descriptionImageId(a.src) || ['alt', 'title'].some(k => a[k] != null && (typeof a[k] !== 'string' || String(a[k]).length > 500)) || ['width', 'height'].some(k => a[k] != null))) return false;
    if (n.type === 'text' ? typeof n.text !== 'string' || !n.text.length : n.text !== undefined) return false;
    if (n.marks !== undefined && (!Array.isArray(n.marks) || n.marks.length > 6 || !inline.includes(n.type) || n.marks.some(m => !m || Object.keys(m).some(k => !['type', 'attrs'].includes(k)) || !['bold', 'italic', 'strike', 'code', 'link'].includes(m.type) || (m.type === 'link' ? !descriptionLink(m.attrs?.href) || Object.keys(m.attrs ?? {}).some(k => !['href', 'target', 'rel', 'class', 'title'].includes(k)) || Object.entries(m.attrs ?? {}).some(([k, v]) => k !== 'href' && v != null && (k === 'title' ? typeof v !== 'string' || v.length > 500 : !(['_blank', 'noopener noreferrer nofollow'].includes(v)))) : Object.keys(m.attrs ?? {}).length > 0)))) return false;
    const allowed = n.type === 'doc' || n.type === 'blockquote' ? blocks : n.type === 'listItem' || n.type === 'taskItem' ? blocks : n.type === 'bulletList' || n.type === 'orderedList' ? ['listItem'] : n.type === 'taskList' ? ['taskItem'] : ['paragraph', 'heading'].includes(n.type) ? inline : n.type === 'codeBlock' ? ['text'] : [];
    if (!['doc', ...blocks, ...inline, 'listItem', 'taskItem'].includes(n.type)) return false;
    if (n.content !== undefined && (!Array.isArray(n.content) || n.content.some(c => !allowed.includes(c?.type) || !check(c, depth + 1)))) return false;
    if (['listItem', 'taskItem'].includes(n.type) && n.content?.[0]?.type !== 'paragraph') return false;
    return !['doc', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem'].includes(n.type) || !!n.content?.length;
  }
  try { return JSON.stringify(value).length <= 100000 && (value as DescriptionNode)?.type === 'doc' && check(value, 0); } catch { return false; }
}
export function descriptionFromText(text: string): DescriptionNode {
  return { type: 'doc', content: text.split('\n').map(line => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })) };
}
export function descriptionText(doc: DescriptionNode): string {
  if (doc.type === 'text') return doc.text ?? '';
  if (doc.type === 'mention') return `<@${doc.attrs?.id}>`;
  if (doc.type === 'image') return String(doc.attrs?.alt || '[Bild]');
  if (doc.type === 'hardBreak') return '\n';
  return (doc.content ?? []).map(descriptionText).join(['paragraph', 'heading', 'codeBlock'].includes(doc.type) ? '' : '\n');
}
/** Kopien enthalten keine Anhänge oder Mitgliedschaften: Formatierung bleibt, interne Bilder/Erwähnungen entfallen. */
export function copyDescription(doc: DescriptionNode | null): DescriptionNode | null {
  if (!doc) return null;
  const copy = (n: DescriptionNode): DescriptionNode => ({ ...n, ...(n.content ? { content: n.content.filter(c => c.type !== 'image' && c.type !== 'mention').map(copy) } : {}) });
  const result = copy(doc);
  if (!result.content?.length) result.content = [{ type: 'paragraph' }];
  return result;
}
