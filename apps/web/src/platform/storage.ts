/**
 * Zugriff auf localStorage, der nie wirft (privates Fenster, gesperrter Speicher, Kontingent voll).
 * `ok` meldet, ob dauerhaft gespeichert werden kann – sonst warnt die App vor dem Schließen.
 */
// 0.315.1: Darf der Browser nichts speichern (Safari mit gesperrten Cookies/Website-Daten), gilt der letzte Stand
// wenigstens, solange die Seite offen ist – sonst springt z. B. die Ansicht bei jedem Wechsel auf „Liste“ zurück.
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
      /* egal */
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

/** Kennung dieses Tabs; bleibt über Neuladen erhalten (sessionStorage), ist aber je Tab verschieden */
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
