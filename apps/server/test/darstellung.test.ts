import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const WHITE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';
const BLACK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';

/**
 * 0.151 (ADR 0153): persönliche Darstellung im Konto (geräteübergreifend, nur für sich selbst) und Instanzgestaltung
 * mit Logo für dunklen Hintergrund und Favicon.
 */
dbDescribe('Darstellung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let ana: { cookie: string; id: string };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
  });

  it('persönliche Wahl: ohne Wahl null, gespeichert je Person, ungültige Werte abgelehnt', async () => {
    const a = client(app, ana.cookie);
    expect((await a.get('/api/me')).data.display).toBeNull();
    const body = { theme: 'dark', density: 'compact', motion: 'reduced', toolbar: 'icons', insights: 'off', insightsHidden: ['tasks', 'time'], style: 'calm' };
    const r = await a.put('/api/me/display', body);
    expect(r.status).toBe(200);
    expect(r.data).toEqual(body);
    expect((await a.put('/api/me/display', body)).status).toBe(200); // Wiederholung gleich
    expect((await a.get('/api/me')).data.display).toEqual(body);
    expect((await a.put('/api/me/display', { ...body, toolbar: 'gross' })).status).toBe(400);
    // gilt nur für sie
    expect((await client(app, admin).get('/api/me')).data.display).toBeNull();
    expect((await a.put('/api/me/display', { ...body, theme: 'neon' })).status).toBe(400);
    expect((await a.put('/api/me/display', { ...body, extra: 1 })).status).toBe(400);
    expect((await client(app).put('/api/me/display', body)).status).toBe(401);
    // 0.200.0: ältere Clients senden `toolbar` noch nicht – dann gilt „auto“
    await a.put('/api/me/display', { theme: 'system', density: 'normal', motion: 'subtle' });
    expect((await a.get('/api/me')).data.display).toEqual({ theme: 'system', density: 'normal', motion: 'subtle', toolbar: 'auto', insights: 'on', insightsHidden: [], style: 'lively' });
    // ADR 0246: hidden tools – unknown ones rejected, duplicates collapse into the fixed order
    expect((await a.put('/api/me/display', { ...body, insightsHidden: ['chat'] })).status).toBe(400);
    expect((await a.put('/api/me/display', { ...body, insightsHidden: ['time', 'tasks', 'time'] })).data.insightsHidden).toEqual(['tasks', 'time']);
  });

  it('Instanz: Logo hell/dunkel und Favicon öffentlich; dunkles Logo wird vererbt; Favicon nur für die Instanz', async () => {
    const a = client(app, admin);
    const r = await a.put('/api/appearance/instance/instance', { opId: op(), expectedVersion: 0, branding: { color: null, logo: BLACK, logoDark: WHITE, favicon: BLACK, teamId: null } });
    expect(r.status).toBe(200);
    const cfg = (await client(app).get('/api/config')).data;
    expect(cfg).toMatchObject({ logo: BLACK, logoDark: WHITE, favicon: BLACK });
    const wsBrand = (await a.get(`/api/appearance/workspace/${ws}`)).data;
    expect(wsBrand.inherited.logoDark).toBe(WHITE);
    expect(wsBrand.effective.logoDark).toBe(WHITE);
    expect((await a.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: 0, branding: { color: null, logo: null, favicon: BLACK, teamId: null } })).status).toBe(400);
    expect((await a.put('/api/appearance/instance/instance', { opId: op(), expectedVersion: 1, branding: { color: null, logo: null, logoDark: 'data:image/png;base64,ZmFrZQ==', teamId: null } })).status).toBe(400);
    // Bestand ohne neue Felder bleibt gültig
    const plain = await a.put('/api/appearance/instance/instance', { opId: op(), expectedVersion: 1, branding: { color: '#1d4ed8', logo: null, teamId: null } });
    expect(plain.status).toBe(200);
    expect((await client(app).get('/api/config')).data).toMatchObject({ logo: null, logoDark: null, favicon: null });
  });

  it('ADR 0359/0360: Vollbild für alle mit Abweichungen je Art, unbekannte Arten abgelehnt', async () => {
    const a = client(app, ana.cookie);
    const base = { theme: 'system', density: 'normal', motion: 'subtle', toolbar: 'auto', insights: 'on', insightsHidden: [], style: 'lively' };
    const r = await a.put('/api/me/display', { ...base, details: { all: 'full', file: 'sheet', poll: 'full' } });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.details).toEqual({ all: 'full', file: 'sheet', poll: 'full' });
    expect((await a.get('/api/me')).data.display.details).toEqual({ all: 'full', file: 'sheet', poll: 'full' });
    expect((await a.put('/api/me/display', { ...base, details: { page: 'full' } })).status).toBe(400);
    await a.put('/api/me/display', base);
    expect((await a.get('/api/me')).data.display.details).toBeUndefined();
  });

  it('ADR 0373: Breite im Projekt – „full“ gespeichert und gemeldet, „fit“ ist der Standard und fehlt in der Antwort', async () => {
    const a = client(app, ana.cookie);
    const base = { theme: 'system', density: 'normal', motion: 'subtle', toolbar: 'auto', insights: 'on', insightsHidden: [], style: 'lively' };
    const r = await a.put('/api/me/display', { ...base, width: 'full' });
    expect(r.status).toBe(200);
    expect(r.data.width).toBe('full');
    expect((await a.get('/api/me')).data.display.width).toBe('full');
    expect((await a.put('/api/me/display', { ...base, width: 'riesig' })).status).toBe(400);
    expect((await a.put('/api/me/display', { ...base, width: 'fit' })).data).toEqual(base);
    expect((await a.get('/api/me')).data.display).toEqual(base);
  });

  it('ADR 0360: Vorgabe der Instanz für Detailansichten – nur die Verwaltung stellt sie, /me meldet „full“', async () => {
    expect((await client(app, ana.cookie).get('/api/admin/detail-default')).status).toBe(403);
    const adm = client(app, admin);
    expect((await adm.get('/api/admin/detail-default')).data).toEqual({ mode: 'sheet' });
    expect((await client(app, ana.cookie).get('/api/me')).data.detailDefault).toBeUndefined();
    const r = await adm.put('/api/admin/detail-default', { opId: op(), mode: 'full' });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toEqual({ mode: 'full' });
    expect((await client(app, ana.cookie).get('/api/me')).data.detailDefault).toBe('full');
    await adm.put('/api/admin/detail-default', { opId: op(), mode: 'sheet' });
    expect((await client(app, ana.cookie).get('/api/me')).data.detailDefault).toBeUndefined();
  });
});
