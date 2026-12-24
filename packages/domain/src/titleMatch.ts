/**
 * ADR 0369: does a suggested task already exist? A plain comparison of titles – no AI, nothing leaves Werft.
 * It finds the same task worded alike ("Busse buchen" / "Bus buchen", "Zelte und Planen besorgen" / "Planen und Zelte
 * besorgen"), not paraphrases ("Reisebus reservieren"). Short titles only match exactly.
 */

const STOP = new Set([
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'und', 'oder', 'fur', 'mit', 'zu', 'zum', 'zur',
  'von', 'vom', 'im', 'in', 'am', 'an', 'auf', 'aus', 'bei', 'bis', 'noch', 'nach', 'uber', 'unter', 'vor',
  'the', 'a', 'an', 'and', 'or', 'for', 'to', 'of', 'with', 'on', 'at', 'by', 'from', 'into',
]);

function stem(w: string): string {
  if (w.length < 5) return w;
  return w.replace(/(en|er|es|e|n|s)$/, '').replace(/(.)\1$/, '$1');
}

/** Lowercase words without accents, punctuation, filler words and common endings */
export function titleWords(title: string): string[] {
  const plain = title
    .toLowerCase()
    // umlauts as plain vowels: plural "Stände" and singular "Stand" meet
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  const words = plain.split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
  return [...new Set(words.map(stem))];
}

/** Same task by its title? Equal words, or nearly all words shared (at least two). */
export function sameTitle(a: string, b: string): boolean {
  const x = titleWords(a);
  const y = titleWords(b);
  if (!x.length || !y.length) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const ys = new Set(y);
  const shared = x.filter((w) => ys.has(w)).length;
  if (shared === x.length && shared === y.length) return true;
  if (shared < 2) return false;
  // one title contains the other completely ("Busse buchen" in "Busse für Ausflug buchen")
  if (shared === Math.min(x.length, y.length)) return true;
  return (2 * shared) / (x.length + y.length) >= 0.75;
}

/** First existing task with the same title – undone tasks before done ones */
export function findSameTitle<T extends { title: string; done?: boolean }>(title: string, existing: readonly T[]): T | null {
  let doneHit: T | null = null;
  for (const e of existing) {
    if (!sameTitle(title, e.title)) continue;
    if (!e.done) return e;
    doneHit ??= e;
  }
  return doneHit;
}
