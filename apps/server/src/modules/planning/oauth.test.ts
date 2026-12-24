import { describe, expect, it, vi } from 'vitest';
const signing = vi.hoisted(() => ({ key: undefined as unknown }));
vi.mock('jose', async (original) => {
  const actual = await original<typeof import('jose')>();
  const pair = await actual.generateKeyPair('RS256');
  signing.key = pair.privateKey;
  const publicKey = { ...await actual.exportJWK(pair.publicKey), kid: 'calendar-test', alg: 'RS256' };
  return { ...actual, createRemoteJWKSet: () => actual.createLocalJWKSet({ keys: [publicKey] }) };
});
import { SignJWT, generateKeyPair } from 'jose';
import { calendarIdentity, oauthConfig, type CalendarRuntime } from './adapters.js';
import { oauthInput } from './input.js';
import { planningKey } from './security.js';
const tenant = '11111111-1111-4111-8111-111111111111';
const otherTenant = '22222222-2222-4222-8222-222222222222';
const runtime: CalendarRuntime = { allowHosts: [], redirectUri: 'https://app.example/api/me/planning/oauth/callback', googleId: 'global', googleSecret: 'global-secret', microsoftId: 'global-ms', microsoftSecret: 'global-ms-secret', oauth: { clientId: 'own-app', clientSecret: 'own-secret', tenant } };
const jwt = (claims: Record<string, unknown> = {}, aud = 'own-app', issuer = `https://login.microsoftonline.com/${tenant}/v2.0`, key = signing.key) =>
  new SignJWT({ nonce: 'nonce', tid: tenant, oid: 'account-object', ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'calendar-test' }).setSubject('app-specific-subject').setAudience(aud).setIssuer(issuer).setIssuedAt().setExpirationTime('5m').sign(key as Parameters<SignJWT['sign']>[0]);

describe('OAuth-App je Kalenderverbindung', () => {
  it('verwendet eigene Credentials und feste Providerhosts', () => {
    expect(oauthConfig('google', runtime)).toMatchObject({ clientId: 'own-app', clientSecret: 'own-secret', token: 'https://oauth2.googleapis.com/token' });
    expect(oauthConfig('microsoft', runtime)).toMatchObject({ clientId: 'own-app', token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, authorize: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize` });
  });
  it.each(['common', 'organizations', 'consumers'])('erlaubt Microsoft-Kontobereich %s', (value) => {
    expect(oauthConfig('microsoft', { ...runtime, oauth: { ...runtime.oauth!, tenant: value } }).token).toContain('/'+value+'/oauth2/');
  });
  it.each(['https://evil.example', '../common', 'common?x=1', 'wrong tenant', 'x'.repeat(512)])('verweigert ungültigen Tenant %s', (value) => {
    expect(() => oauthInput.parse({ provider: 'microsoft', zone: 'UTC', application: { clientId: 'app', clientSecret: 'secret', tenant: value } })).toThrow();
    expect(() => oauthConfig('microsoft', { ...runtime, oauth: { ...runtime.oauth!, tenant: value } })).toThrow();
  });
  it('bindet signierte Identität an Client, Nonce und Tenant', async () => {
    const token = await jwt();
    expect(await calendarIdentity('microsoft', runtime, token, 'nonce')).toMatchObject({ identity: `https://login.microsoftonline.com/${tenant}/v2.0/account-object`, legacyIdentity: `https://login.microsoftonline.com/${tenant}/v2.0/app-specific-subject` });
    await expect(calendarIdentity('microsoft', runtime, token, 'wrong')).rejects.toThrow();
    await expect(calendarIdentity('microsoft', runtime, await jwt({}, 'foreign-client'), 'nonce')).rejects.toThrow();
    await expect(calendarIdentity('microsoft', runtime, await jwt({ tid: otherTenant }, 'own-app', `https://login.microsoftonline.com/${otherTenant}/v2.0`), 'nonce')).rejects.toThrow('Tenant');
    const otherKey = (await generateKeyPair('RS256')).privateKey;
    await expect(calendarIdentity('microsoft', runtime, await jwt({}, 'own-app', undefined, otherKey), 'nonce')).rejects.toThrow();
  });
  it('erhält bei Google die geprüfte Kontoidentität', async () => {
    const token = await jwt({}, 'own-app', 'https://accounts.google.com');
    expect((await calendarIdentity('google', runtime, token, 'nonce')).identity).toBe('https://accounts.google.com/app-specific-subject');
  });
  it('leitet einen stabilen getrennten Schlüssel ab; expliziter Schlüssel hat Vorrang', () => {
    const secret = 'instance-secret-'.repeat(4);
    expect(planningKey(undefined, secret)).toEqual(planningKey(undefined, secret));
    expect(planningKey(undefined, secret)).not.toEqual(planningKey(undefined, secret+'x'));
    expect(planningKey('ab'.repeat(32), secret)).toEqual(Buffer.from('ab'.repeat(32), 'hex'));
    expect(() => planningKey('invalid', secret)).toThrow();
    expect(() => planningKey(undefined, 'short')).toThrow();
  });
});
