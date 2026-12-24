/**
 * Access to localStorage, which never throws (private window, locked storage, quota full). `ok` reports whether
 * it can be stored permanently – otherwise the app warns against closing.
 */
// 0.315.1: If the browser is not allowed to store anything (safari with blocked cookies/website data), the last state applies
// At least as long as the page is open – otherwise, for example, the view jumps back to “List” every time it changes.
const memory = new Map<string, string>();

export const storage = {
  ok: probe(),
  get<T>(key: string): T | undefined {
    try {
      const raw = memory.get(key) ?? localStorage.getItem(key);
      return raw == null ? undefined : (JSON.parse(raw) as T);
    } catch {
      return undefined;
    }
  },
  set(key: string, value: unknown): boolean {
    let raw: string | undefined;
    try {
      raw = JSON.stringify(value);
      localStorage.setItem(key, raw);
      memory.delete(key);
      return true;
    } catch {
      if (raw !== undefined) memory.set(key, raw);
      return false;
    }
  },
  remove(key: string) {
    memory.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {
      /* Any */
    }
  },
};

function probe(): boolean {
  try {
    const k = '__werft_probe';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

/** Identifier of this tab; remains via reload (sessionStorage), but is different per tab */
export function tabId(): string {
  try {
    let id = sessionStorage.getItem('werft.tab');
    if (!id) {
      id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem('werft.tab', id);
    }
    return id;
  } catch {
    return 'mem-' + Math.random().toString(36).slice(2, 10);
  }
}
