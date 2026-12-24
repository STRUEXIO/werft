/* Offline status of jointly written pages in the browser (small, without Yjs – also loaded when logging out) */

export const draftKey = (userId: string, pageId: string) => `werft.ydoc.${userId}.${pageId}`;
export interface StoredDraft {
  docId: string;
  update: string;
}
export function readDraft(key: string): StoredDraft | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as StoredDraft) : null;
  } catch {
    return null;
  }
}
export function writeDraft(key: string, d: StoredDraft | null) {
  try {
    if (d) localStorage.setItem(key, JSON.stringify(d));
    else localStorage.removeItem(key);
  } catch {
    /* Memory full or blocked: then only in the memory of this tab */
  }
}
/** Log out: Remove all offline stands of this person */
export function clearDocDrafts(userId: string) {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(`werft.ydoc.${userId}.`)) localStorage.removeItem(k);
  } catch {
    /* Any */
  }
}

