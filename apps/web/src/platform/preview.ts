/**
 * “Consider as a guest” (P21): The project management opens a project with `?als=<Gast-ID>` in its own tab.
 * This tab sends for each request `x-werft-als`; the server responds with the view of the guest and rejects
 * changes. Without live matching and without offline storage - otherwise the guest view ended up in the cache
 * of the line.
 */
export interface Preview {
  projectId: string;
  userId: string;
}

const KEY = 'werft.als';
let current: Preview | null = null;

function read(): Preview | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Preview) : null;
  } catch {
    return null;
  }
}

/** At start: `?als=` Take it from the address (and remove it from the address) */
export function initPreview() {
  current = read();
  const url = new URL(location.href);
  const als = url.searchParams.get('als');
  const m = /^\/p\/([0-9a-f-]{36})/.exec(url.pathname);
  if (als && m && (/^[A-Za-z0-9_-]{1,100}$/.test(als) || /^~scope:(view|comment|execute|edit):[01]:[0-9a-f,-]{0,800}(:w=[a-z,]{0,120})?$/.test(als))) {
    current = { projectId: m[1]!, userId: als };
    try {
      sessionStorage.setItem(KEY, JSON.stringify(current));
    } catch {
      /* Then only applies until reloading */
    }
    url.searchParams.delete('als');
    history.replaceState(history.state, '', url);
  }
}

export const preview = () => current;

export function endPreview(projectId: string) {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* Any */
  }
  current = null;
  window.close();
  // If the tab cannot be closed: load normal view
  location.href = `/p/${projectId}`;
}

/** W09: Preview with planned scope (no one has yet invited) – same bill as for a real guest */
export function plannedPreviewId(access: string, whole: boolean, areaIds: string[], tools: string | null = null) {
  // ADR 0235: `:w=<Werkzeuge>` – shared tools (empty = only tasks); missing = all
  return `~scope:${access}:${whole ? 1 : 0}:${whole ? '' : areaIds.join(',')}${tools !== null ? `:w=${tools}` : ''}`;
}
export const isPlanned = (userId: string) => userId.startsWith('~scope:');
