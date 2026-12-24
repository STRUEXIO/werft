import { beforeAll, beforeEach, afterAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { dbDescribe, resetDatabase, makeApp, client, setupInstance, inviteNewUser } from './helpers.js';
import { db, sql } from '../src/platform/db/index.js';
import { planConnection, planOAuth, planSource } from '../src/modules/planning/schema.js';
import { startOAuth, finishOAuth, calendarApplication, calendarKey, timeline, updateConnection } from '../src/modules/planning/service.js';
import { oauthInput } from '../src/modules/planning/input.js';
import { openPlan, sealPlan, planHttp, planHash } from '../src/modules/planning/security.js';
import { calendarIdentity, type CalendarSecret } from '../src/modules/planning/adapters.js';
import { syncNextCalendar } from '../src/modules/planning/worker.js';
vi.mock('../src/modules/planning/security.js', async original => ({ ...await original<typeof import('../src/modules/planning/security.js')>(), planHttp: vi.fn() }));
// Anbieterantworten simuliert; Tokenprüfung separat mit echten Signaturen in oauth.test.ts.
vi.mock('../src/modules/planning/adapters.js', async original => ({ ...await original<typeof import('../src/modules/planning/adapters.js')>(), calendarIdentity: vi.fn() }));
const tenantA = '11111111-1111-4111-8111-111111111111', tenantB = '22222222-2222-4222-8222-222222222222';
const appA = { clientId: 'app-a', clientSecret: 'secret-a', tenant: tenantA };
const appB = { clientId: 'app-b', clientSecret: 'secret-b', tenant: tenantB };
const response = (body: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(body) });

dbDescribe('Eigene OAuth-Apps pro Kalenderkonto', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let owner: { id: string; cookie: string }, other: { id: string; cookie: string };
  beforeAll(async () => {
    for (const field of ['KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET']) vi.stubEnv('WERFT_PLAN_'+field, '');
    await resetDatabase();
    app = await makeApp();
    const initial = await setupInstance(app,'oauth-owner@example.invalid');
    const me = await client(app,initial.cookie).get<{user:{id:string}}>('/api/me');
    owner = {id:me.data.user.id,cookie:initial.cookie};
    other = await inviteNewUser(app,initial.cookie,initial.workspaceId,'oauth-other@example.invalid');
  });
  beforeEach(async () => {
    await db.delete(planConnection); await db.delete(planOAuth);
    vi.mocked(planHttp).mockReset(); vi.mocked(calendarIdentity).mockReset();
    vi.mocked(planHttp).mockImplementation(async (url, options) => {
      if (url.endsWith('/token')) {
        const body = new URLSearchParams(options?.body);
        const code = body.get('code') ?? body.get('refresh_token')!.replace('refresh:', '');
        return response({ access_token: 'access:'+code, refresh_token: 'refresh:'+code, expires_in: 3600, id_token: code });
      }
      if (url.includes('/calendarList')) return response({ items: [{ id: 'calendar', summary: 'Demo', timeZone: 'UTC' }] });
      if (url.includes('/me/calendars') && !url.includes('calendarView')) return response({ value: [{ id: 'calendar', name: 'Demo', color: 'auto', canEdit: true }] });
      if (url.includes('calendarView')) return response({ value: [] });
      if (url.includes('/events?')) return response({ items: [], nextSyncToken: 'done' });
      throw new Error('Unerwartete Testanfrage');
    });
    vi.mocked(calendarIdentity).mockImplementation(async (provider, runtime, token) => ({ identity: provider+':'+token, legacyIdentity: provider+':legacy:'+token, account: 'demo@example.invalid' }));
  });
  afterAll(async () => { vi.unstubAllEnvs(); await sql.end(); });
  async function connect(userId: string, provider: 'google' | 'microsoft', application: typeof appA, account: string) {
    const { url } = await startOAuth(userId, oauthInput.parse({ provider, zone: 'UTC', application }));
    await finishOAuth(userId, new URL(url).searchParams.get('state')!, account);
    return (await db.select().from(planConnection).where(eq(planConnection.identity, provider+':'+account))).find(c=>c.userId===userId)!;
  }
  it('verbindet mehrere Tenants und Nutzer ohne OAuth-ENV und hält Secrets privat', async () => {
    const a = await connect(owner.id, 'microsoft', appA, 'tenant-a');
    const b = await connect(owner.id, 'microsoft', appB, 'tenant-b');
    await connect(other.id, 'microsoft', appB, 'tenant-a');
    expect(a.id).not.toBe(b.id);
    expect(a.secret).not.toContain('secret-a');
    expect(openPlan<CalendarSecret>(a.secret, calendarKey(), owner.id).oauth).toEqual(appA);
    const view = await timeline(owner.id, '2026-11-03', '2026-11-04', 'UTC');
    expect(view.connections).toHaveLength(2);
    expect(view.providers.find(p=>p.provider==='google')).toMatchObject({ enabled:true, defaultConfigured:false });
    const publicData = JSON.stringify(view)+JSON.stringify(await calendarApplication(owner.id,a.id));
    expect(publicData).not.toContain('secret-a'); expect(publicData).not.toContain('refresh:'); expect(publicData).not.toContain('access:');
    const ownResponse = await client(app,owner.cookie).get('/api/me/planning/connections/'+a.id+'/oauth');
    expect(ownResponse.status).toBe(200);
    expect(ownResponse.data).toMatchObject({ clientId:'app-a', tenant:tenantA, hasClientSecret:true });
    expect((await client(app,other.cookie).get('/api/me/planning/connections/'+a.id+'/oauth')).status).toBe(404);
    const calls=vi.mocked(planHttp).mock.calls.filter(([url])=>url.endsWith('/token'));
    expect(calls[0]![0]).toContain('/'+tenantA+'/'); expect(new URLSearchParams(calls[0]![1]!.body).get('client_secret')).toBe('secret-a');
    expect(calls[1]![0]).toContain('/'+tenantB+'/'); expect(new URLSearchParams(calls[1]![1]!.body).get('client_secret')).toBe('secret-b');
  });
  it('bindet State an den Nutzer und verhindert Wiederverwendung', async () => {
    const {url}=await startOAuth(owner.id,oauthInput.parse({provider:'google',zone:'UTC',application:appA}));
    const state=new URL(url).searchParams.get('state')!;
    const [flow]=await db.select().from(planOAuth).where(eq(planOAuth.id,planHash(state)));
    expect(flow!.secret).not.toContain('secret-a');
    await expect(finishOAuth(other.id,state,'google-a')).rejects.toThrow('abgelaufen');
    await finishOAuth(owner.id,state,'google-a');
    await expect(finishOAuth(owner.id,state,'google-a')).rejects.toThrow('abgelaufen');
  });
  it('erneuert Tokens mit den Credentials der jeweiligen Verbindung', async () => {
    const a=await connect(owner.id,'microsoft',appA,'tenant-a');
    const b=await connect(owner.id,'google',appB,'google-b');
    for(const c of [a,b]) {
      const secret=openPlan<CalendarSecret>(c.secret,calendarKey(),owner.id);
      await db.update(planConnection).set({secret:sealPlan({...secret,expiresAt:0},calendarKey(),owner.id)}).where(eq(planConnection.id,c.id));
      await db.update(planSource).set({enabled:true,nextSyncAt:new Date(0)}).where(eq(planSource.connectionId,c.id));
    }
    vi.mocked(planHttp).mockClear();
    expect(await syncNextCalendar()).toBe(true); expect(await syncNextCalendar()).toBe(true);
    const requests=vi.mocked(planHttp).mock.calls.filter(([url])=>url.endsWith('/token'));
    expect(requests).toHaveLength(2);
    expect(requests.map(([,options])=>new URLSearchParams(options!.body).get('client_secret')).sort()).toEqual(['secret-a','secret-b']);
    expect((await db.select().from(planSource)).every(s=>s.health==='ready')).toBe(true);
  });
  it('behält ein gespeichertes Secret bei und ersetzt es erst nach erfolgreicher Anmeldung', async () => {
    const c=await connect(owner.id,'google',appA,'google-a');
    const input=oauthInput.parse({provider:'google',zone:'UTC',reconnectId:c.id,expectedVersion:c.version,application:{clientId:appA.clientId}});
    const {url}=await startOAuth(owner.id,input);
    expect((await db.select().from(planConnection).where(eq(planConnection.id,c.id)))[0]!.secret).toBe(c.secret);
    await finishOAuth(owner.id,new URL(url).searchParams.get('state')!,'google-a');
    expect((await calendarApplication(owner.id,c.id)).version).toBe(c.version+1);
    await expect(startOAuth(owner.id,{...input,expectedVersion:c.version+1,application:{clientId:'different',tenant:'common'}})).rejects.toThrow('Client-Secret');
    const renewed=await startOAuth(owner.id,{...input,expectedVersion:c.version+1,application:{clientId:appA.clientId,clientSecret:'rotated-secret',tenant:'common'}});
    await finishOAuth(owner.id,new URL(renewed.url).searchParams.get('state')!,'google-a');
    const [saved]=await db.select().from(planConnection).where(eq(planConnection.id,c.id));
    expect(openPlan<CalendarSecret>(saved!.secret,calendarKey(),owner.id).oauth?.clientSecret).toBe('rotated-secret');
  });
  it('übernimmt bestehende ENV-Verbindungen und migriert die Microsoft-Identität', async () => {
    vi.stubEnv('WERFT_PLAN_MICROSOFT_CLIENT_ID', 'legacy-app');
    vi.stubEnv('WERFT_PLAN_MICROSOFT_CLIENT_SECRET', 'legacy-secret');
    try {
      const initial = await startOAuth(owner.id, oauthInput.parse({provider:'microsoft',zone:'UTC'}));
      await finishOAuth(owner.id,new URL(initial.url).searchParams.get('state')!,'legacy-account');
      const [c] = await db.select().from(planConnection);
      const stored = openPlan<CalendarSecret>(c!.secret,calendarKey(),owner.id);
      expect(stored.oauth?.clientSecret).toBe('legacy-secret');
      delete stored.oauth;
      await db.update(planConnection).set({identity:'microsoft:legacy:legacy-account',secret:sealPlan(stored,calendarKey(),owner.id)}).where(eq(planConnection.id,c!.id));
      expect(await calendarApplication(owner.id,c!.id)).toMatchObject({clientId:'legacy-app',hasClientSecret:true});
      const renewal=await startOAuth(owner.id,oauthInput.parse({provider:'microsoft',zone:'UTC',reconnectId:c!.id}));
      // Laufende Anmeldung behält ihren Snapshot, auch wenn ENV danach geändert wird.
      vi.stubEnv('WERFT_PLAN_MICROSOFT_CLIENT_ID','');
      vi.stubEnv('WERFT_PLAN_MICROSOFT_CLIENT_SECRET','');
      await finishOAuth(owner.id,new URL(renewal.url).searchParams.get('state')!,'legacy-account');
      const [updated]=await db.select().from(planConnection);
      expect(updated!.id).toBe(c!.id);
      expect(updated!.identity).toBe('microsoft:legacy-account');
      expect(openPlan<CalendarSecret>(updated!.secret,calendarKey(),owner.id).oauth?.clientId).toBe('legacy-app');
      const again=await startOAuth(owner.id,oauthInput.parse({provider:'microsoft',zone:'UTC',reconnectId:c!.id}));
      expect(new URL(again.url).searchParams.get('client_id')).toBe('legacy-app');
    } finally {
      vi.stubEnv('WERFT_PLAN_MICROSOFT_CLIENT_ID','');
      vi.stubEnv('WERFT_PLAN_MICROSOFT_CLIENT_SECRET','');
    }
  });
  it('verweigert fremde Verbindungen, falsche Anbieter und überholte Anmeldungen', async () => {
    const c=await connect(owner.id,'microsoft',appA,'tenant-a');
    const input=oauthInput.parse({provider:'microsoft',zone:'UTC',reconnectId:c.id});
    await expect(startOAuth(other.id,input)).rejects.toThrow();
    await expect(startOAuth(owner.id,{...input,provider:'google'})).rejects.toThrow('Anbieter');
    const {url}=await startOAuth(owner.id,input);
    await updateConnection(owner.id,c.id,{opId:'pause-during-auth',expectedVersion:c.version,name:c.name,paused:true});
    await expect(finishOAuth(owner.id,new URL(url).searchParams.get('state')!,'tenant-a')).rejects.toThrow('inzwischen');
    const [saved]=await db.select().from(planConnection).where(eq(planConnection.id,c.id));
    expect(saved!.paused).toBe(true);expect(saved!.secret).toBe(c.secret);
  });
});
