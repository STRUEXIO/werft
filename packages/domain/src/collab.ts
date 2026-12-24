/**
 * Collaboration (package P6): comments with mentions, reactions, attachments.
 */

/** Fixed selection of reactions – deliberately small (no emoji toolkit) */
export const REACTIONS = ['👍', '❤️', '🎉', '😄', '👀', '✅'] as const;
export type Reaction = (typeof REACTIONS)[number];

export const COMMENT_MAX = 10_000;

/**
 * Mentions are in the text as `<@nutzer-id>` So the text remains independent of the name; always the current
 * name from the project is displayed.
 */
export const MENTION_PATTERN = /<@([A-Za-z0-9_-]{1,100})>/g;

export function mentionsIn(text: string): string[] {
  return [...new Set([...text.matchAll(MENTION_PATTERN)].map((m) => m[1]!))];
}

/** Breaking text into pieces: plain text, mention, link – for secure display without HTML */
export type TextPart = { kind: 'text'; text: string } | { kind: 'mention'; userId: string } | { kind: 'task'; key: string } | { kind: 'link'; href: string };

const TOKEN = /<@([A-Za-z0-9_-]{1,100})>|(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;

/**
 * P25: task key ()course-42 in plain language – only abbreviations that exist (`keys`), so that “ISO-9001” or
 * “COVID-19" is not a link.
 */
const TASK_KEY = /(?<![A-Za-z0-9-])([A-Z][A-Z0-9]{1,5})-(\d{1,7})(?![A-Za-z0-9])/g;

export function splitText(text: string, keys?: ReadonlySet<string>): TextPart[] {
  const parts = splitBase(text);
  if (!keys?.size) return parts;
  const out: TextPart[] = [];
  for (const p of parts) {
    if (p.kind !== 'text') {
      out.push(p);
      continue;
    }
    let last = 0;
    for (const m of p.text.matchAll(TASK_KEY)) {
      if (!keys.has(m[1]!)) continue;
      if (m.index! > last) out.push({ kind: 'text', text: p.text.slice(last, m.index) });
      out.push({ kind: 'task', key: m[0] });
      last = m.index! + m[0].length;
    }
    if (last < p.text.length) out.push({ kind: 'text', text: p.text.slice(last) });
  }
  return out;
}

function splitBase(text: string): TextPart[] {
  const out: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[1]) out.push({ kind: 'mention', userId: m[1] });
    else out.push({ kind: 'link', href: m[2]! });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** Images that the browser is allowed to display directly (embedded) – everything else is only downloaded */
export const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0).replace('.', ',')} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}
