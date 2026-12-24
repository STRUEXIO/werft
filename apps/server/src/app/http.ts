/**
 * JSON-Response that takes over the session cookies of a Better-Auth-response `c.json(...)` and afterwards
 * `headers.append('set-cookie', …)`: `@hono/node-server` replaces the global server operation `Response`, and
 * subsequently attached set cookie headers are lost (real-time test covers this).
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
  // Fallback: aggregated header; disconnect commas that start a new cookie (not in dates)
  return joined ? joined.split(/,(?=\s*[A-Za-z0-9_.-]+=)/).map((s) => s.trim()) : [];
}
