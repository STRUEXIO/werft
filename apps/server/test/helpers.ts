import { describe } from 'vitest';
import { setCookiesOf } from '../src/app/http.js';

export const hasDb = !!process.env.WERFT_TEST_DATABASE_URL;
/** describe, das ohne Test-Datenbank übersprungen wird (z. B. im Docker-Build) */
export const dbDescribe = describe.skipIf(!hasDb);

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

let counter = 0;
export const op = () => `op_${Date.now().toString(36)}_${(counter++).toString(36)}`;

/** Leert die Test-Datenbank und spielt die Migrationen ein */
export async function resetDatabase() {
  const { sql, runMigrations } = await import('../src/platform/db/index.js');
  // Wait for audit entries written in the background (403 after the response) – otherwise their insert deadlocks with
  // dropping the schema (CI: "deadlock detected" in gaesteliste). Retry on a deadlock anyway, for any other straggler.
  await (await import('../src/platform/audit.js')).settleAudit();
  for (let attempt = 1; ; attempt++) {
    try {
      await sql.unsafe('drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;');
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== '40P01' || attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
  await runMigrations();
  const { resetRateLimits } = await import('../src/platform/ratelimit.js');
  await resetRateLimits();
  const { sentMails } = await import('../src/platform/mail.js');
  sentMails.length = 0;
}

export async function makeApp(): Promise<App> {
  const { createApp } = await import('../src/app/app.js');
  return createApp() as unknown as App;
}

export function cookieFrom(res: Response): string {
  return setCookiesOf(res)
    .map((c) => c.split(';')[0])
    .join('; ');
}

export function client(app: App, cookie?: string) {
  const call = async <T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T; res: Response }> => {
    const res = await app.request(path, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        origin: 'http://localhost:3999',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.clone().text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data: data as T, res };
  };
  return {
    get: <T = any>(p: string) => call<T>('GET', p),
    post: <T = any>(p: string, b: unknown = {}) => call<T>('POST', p, b),
    patch: <T = any>(p: string, b: unknown) => call<T>('PATCH', p, b),
    put: <T = any>(p: string, b: unknown) => call<T>('PUT', p, b),
    del: <T = any>(p: string, b?: unknown) => call<T>('DELETE', p, b),
  };
}

/** Ersteinrichtung: erstes Konto (Instanz-Admin) + erster Workspace */
export async function setupInstance(app: App, email = 'admin@werft.test', workspaceName = 'natec') {
  const { setSetupKeyForTests } = await import('../src/platform/setup.js');
  setSetupKeyForTests('test-key');
  const r = await client(app).post<{ workspaceId: string }>('/api/setup', {
    key: 'test-key',
    name: 'Ada Admin',
    email,
    password: 'geheim-1234',
    workspaceName,
  });
  if (r.status !== 201) throw new Error(`Einrichtung fehlgeschlagen: ${r.status} ${JSON.stringify(r.data)}`);
  return { cookie: cookieFrom(r.res), workspaceId: r.data.workspaceId };
}

/** Lädt jemanden in einen Workspace ein und legt dabei das Konto an */
export async function inviteNewUser(app: App, adminCookie: string, workspaceId: string, email: string, role: 'member' | 'admin' = 'member') {
  const inv = await client(app, adminCookie).post<{ acceptUrl: string }>(`/api/workspaces/${workspaceId}/invitations`, { opId: op(), email, role });
  if (inv.status !== 201) throw new Error(`Einladung fehlgeschlagen: ${inv.status} ${JSON.stringify(inv.data)}`);
  const token = inv.data.acceptUrl.split('/').pop()!;
  const acc = await client(app).post(`/api/invitations/${token}/accept`, { name: email.split('@')[0], password: 'geheim-1234' });
  if (acc.status !== 201) throw new Error(`Annehmen fehlgeschlagen: ${acc.status} ${JSON.stringify(acc.data)}`);
  const me = await client(app, cookieFrom(acc.res)).get<{ user: { id: string } }>('/api/me');
  return { cookie: cookieFrom(acc.res), id: me.data.user.id };
}

export async function signIn(app: App, email: string, password = 'geheim-1234') {
  const r = await client(app).post('/api/auth/sign-in/email', { email, password });
  if (r.status !== 200) throw new Error(`Anmeldung fehlgeschlagen: ${r.status} ${JSON.stringify(r.data)}`);
  return cookieFrom(r.res);
}
