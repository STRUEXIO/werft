/**
 * ADR 0367: In Klartext-Feldern (Chats, Journal-Kommentare, Ergebnisse, Mail-Antworten) gilt ``` als Codeblock –
 * wie in Markdown. Nur zur Anzeige; gespeichert bleibt der Text unverändert.
 */
export type FencePart = { kind: 'text'; text: string } | { kind: 'code'; code: string };

const FENCE = /```[^\n`]*\n([\s\S]*?)\n?```[^\S\n]*(?:\n|$)/g;

export function splitFences(body: string): FencePart[] {
  if (!body.includes('```')) return [{ kind: 'text', text: body }];
  const parts: FencePart[] = [];
  let last = 0;
  for (const m of body.matchAll(FENCE)) {
    if (m.index > last) parts.push({ kind: 'text', text: body.slice(last, m.index) });
    parts.push({ kind: 'code', code: m[1]! });
    last = m.index + m[0].length;
  }
  if (last < body.length) parts.push({ kind: 'text', text: body.slice(last) });
  return parts.length ? parts : [{ kind: 'text', text: body }];
}
