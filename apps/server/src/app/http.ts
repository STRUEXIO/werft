/**
 * JSON-Antwort, die die Sitzungs-Cookies einer Better-Auth-Antwort übernimmt. Nicht `c.json(...)` und danach
 * `headers.append('set-cookie', …)`: `@hono/node-server` ersetzt im Serverbetrieb die globale `Response`, und
 * nachträglich angehängte Set-Cookie-Header gehen dabei verloren (Realtime-Test deckt das ab).
 */
export function jsonWithCookies(body: unknown, status: number, from: Response): Response {
  const headers = new Headers({ 'content-type': 'application/json; charset=UTF-8' });
  for (const cookie of setCookiesOf(from)) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export function setCookiesOf(res: Response): string[] {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (list.length) return list;
  const joined = res.headers.get('set-cookie');
  // Fallback: zusammengefasster Header; an Kommas trennen, die einen neuen Cookie beginnen (nicht in Datumsangaben)
  return joined ? joined.split(/,(?=\s*[A-Za-z0-9_.-]+=)/).map((s) => s.trim()) : [];
}
