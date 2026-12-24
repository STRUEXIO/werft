import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

const fixture = (n: string) => readFileSync(new URL(`./fixtures/saml/${n}`, import.meta.url), 'utf8');
const IDP = 'https://idp.example.test/entity';

/** Minimal identity provider: answers an AuthnRequest with a response whose assertion is signed */
function respond(o: { requestId: string | null; acs: string; audience: string; nameId: string; email?: string; key?: string; issuer?: string; assertionId?: string }) {
  const now = new Date();
  const later = new Date(now.getTime() + 5 * 60_000).toISOString();
  const aid = o.assertionId ?? `_a${randomUUID().replace(/-/g, '')}`;
  const irt = o.requestId ? ` InResponseTo="${o.requestId}"` : '';
  const assertion =
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${aid}" Version="2.0" IssueInstant="${now.toISOString()}">` +
    `<saml:Issuer>${o.issuer ?? IDP}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">${o.nameId}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${later}" Recipient="${o.acs}"${irt}/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${new Date(now.getTime() - 60_000).toISOString()}" NotOnOrAfter="${later}"><saml:AudienceRestriction><saml:Audience>${o.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="${aid}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    (o.email ? `<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${o.email}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` : '') +
    `</saml:Assertion>`;
  const sig = new SignedXml({ privateKey: o.key ?? fixture('idp-key.pem'), signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#' });
  sig.addReference({ xpath: "//*[local-name(.)='Assertion']", transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'], digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256' });
  sig.computeSignature(assertion, { location: { reference: "//*[local-name(.)='Issuer']", action: 'after' } });
  const xml =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_r${randomUUID().replace(/-/g, '')}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${o.acs}"${irt}>` +
    `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${o.issuer ?? IDP}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${sig.getSignedXml()}</samlp:Response>`;
  return Buffer.from(xml).toString('base64');
}

/**
 * ADR 0279: SAML sign-in. Only answers to our own requests, signed by the configured certificate, once; never creates
 * accounts; links via profile or for SCIM-created accounts of the provider's workspace.
 */
dbDescribe('SAML-Anmeldung (ADR 0279)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: string;
  let ana: { cookie: string; id: string };
  const pid = randomUUID();
  let acs: string;
  let entityId: string;

  const begin = async (path: string, cookie?: string) => {
    const r = await app.request(path, { headers: cookie ? { cookie } : {} });
    const loc = r.headers.get('location') ?? '';
    if (!loc.startsWith('https://idp.example.test')) return { loc, relay: '', requestId: '' };
    const u = new URL(loc);
    const request = inflateRawSync(Buffer.from(u.searchParams.get('SAMLRequest')!, 'base64')).toString();
    return { loc, relay: u.searchParams.get('RelayState')!, requestId: /ID="([^"]+)"/.exec(request)![1]! };
  };
  const post = async (SAMLResponse: string, RelayState: string) => {
    const r = await app.request(`/saml/${pid}/acs`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://idp.example.test' }, body: new URLSearchParams({ SAMLResponse, RelayState }).toString() });
    return r.headers.get('location') ?? '';
  };
  const finish = async (loc: string) => {
    const r = await app.request(loc);
    return { status: r.status, loc: r.headers.get('location'), cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
  });

  it('Instanz-Admin legt einen SAML-Anbieter an; Zertifikat wird geprüft', async () => {
    const base = { opId: op(), id: pid, expectedVersion: 0, label: 'Firmen-Login', protocol: 'saml', issuer: IDP, ssoUrl: 'https://idp.example.test/sso', workspaceId: ws, enabled: true };
    expect((await client(app, ana.cookie).put('/api/admin/identity-providers', { ...base, certificate: fixture('idp-cert.pem') })).status).toBe(403);
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...base, certificate: 'kein Zertifikat' })).status).toBe(422);
    expect((await client(app, admin).put('/api/admin/identity-providers', { ...base, ssoUrl: 'http://idp.example.test/sso', certificate: fixture('idp-cert.pem') })).status).toBe(400);
    const r = await client(app, admin).put('/api/admin/identity-providers', { ...base, certificate: fixture('idp-cert.pem') });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ protocol: 'saml', hasSecret: false, entityId: expect.stringContaining(`/saml/${pid}/metadata`), callbackUrl: expect.stringContaining(`/saml/${pid}/acs`) });
    acs = r.data.callbackUrl;
    entityId = r.data.entityId;
    const meta = await app.request(`/saml/${pid}/metadata`);
    expect(meta.headers.get('content-type')).toContain('samlmetadata+xml');
    const xml = await meta.text();
    expect(xml).toContain(entityId);
    expect(xml).toContain(acs);
    const cfg = await client(app).get('/api/config');
    expect(cfg.data.loginProviders).toContainEqual({ id: `saml-${pid}`, label: 'Firmen-Login', protocol: 'saml' });
  });

  it('ohne Verknüpfung keine Anmeldung; Verknüpfung nur mit Sitzung', async () => {
    const s = await begin(`/saml/${pid}/login?callbackURL=/projekte`);
    expect(s.loc).toMatch(/^https:\/\/idp\.example\.test\/sso\?SAMLRequest=/);
    expect(await post(respond({ requestId: s.requestId, acs, audience: entityId, nameId: 'ana-1', email: 'ana@werft.test' }), s.relay)).toBe('/anmelden?providerError=1');
    expect((await begin(`/saml/${pid}/link`)).loc).toBe('/?loginMethods=error');
    let l = await begin(`/saml/${pid}/link`, ana.cookie);
    expect(await post(respond({ requestId: l.requestId, acs, audience: entityId, nameId: 'ana-1', email: 'jemand@anders.test' }), l.relay)).toBe('/?loginMethods=error');
    l = await begin(`/saml/${pid}/link`, ana.cookie);
    expect(await post(respond({ requestId: l.requestId, acs, audience: entityId, nameId: 'ana-1', email: 'ana@werft.test' }), l.relay)).toBe('/?loginMethods=linked');
  });

  it('meldet verknüpfte Konten an – über einen einmaligen Code', async () => {
    const s = await begin(`/saml/${pid}/login?callbackURL=/projekte`);
    const loc = await post(respond({ requestId: s.requestId, acs, audience: entityId, nameId: 'ana-1' }), s.relay);
    expect(loc).toMatch(/^\/api\/auth\/sign-in-code\?code=/);
    const f = await finish(loc);
    expect(f.status).toBe(302);
    expect(f.loc).toBe('/projekte');
    const me = await client(app, f.cookie).get('/api/me');
    expect(me.data.user.id).toBe(ana.id);
    expect((await finish(loc)).loc).toBe('/anmelden?providerError=1');
  });

  it('lehnt fremde Signatur, falsches Publikum, unaufgeforderte und wiederholte Antworten ab', async () => {
    const fail = '/anmelden?providerError=1';
    let s = await begin(`/saml/${pid}/login`);
    expect(await post(respond({ requestId: s.requestId, acs, audience: entityId, nameId: 'ana-1', key: fixture('other-key.pem') }), s.relay)).toBe(fail);
    s = await begin(`/saml/${pid}/login`);
    expect(await post(respond({ requestId: s.requestId, acs, audience: 'https://andere.example', nameId: 'ana-1' }), s.relay)).toBe(fail);
    s = await begin(`/saml/${pid}/login`);
    expect(await post(respond({ requestId: s.requestId, acs, audience: entityId, nameId: 'ana-1', issuer: 'https://boese.example' }), s.relay)).toBe(fail);
    s = await begin(`/saml/${pid}/login`);
    expect(await post(respond({ requestId: null, acs, audience: entityId, nameId: 'ana-1' }), s.relay)).toBe(fail);
    // answer to another flow's request with this flow's RelayState
    const a = await begin(`/saml/${pid}/login`);
    const b = await begin(`/saml/${pid}/login`);
    expect(await post(respond({ requestId: a.requestId, acs, audience: entityId, nameId: 'ana-1' }), b.relay)).toBe(fail);
    // replay of an accepted response
    s = await begin(`/saml/${pid}/login`);
    const ok = respond({ requestId: s.requestId, acs, audience: entityId, nameId: 'ana-1' });
    expect(await post(ok, s.relay)).toMatch(/sign-in-code/);
    expect(await post(ok, s.relay)).toBe(fail);
  });

  it('SCIM-angelegte Konten des Workspaces werden beim ersten Mal per E-Mail verknüpft', async () => {
    const t = (await client(app, admin).post(`/api/workspaces/${ws}/scim-tokens`, { opId: op(), id: randomUUID(), name: 'IdP' })).data.secret;
    const created = await app.request('/scim/v2/Users', { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/scim+json' }, body: JSON.stringify({ userName: 'neu@firma.test', displayName: 'Neu' }) });
    const uid = (await created.json()).id;
    const s = await begin(`/saml/${pid}/login`);
    const f = await finish(await post(respond({ requestId: s.requestId, acs, audience: entityId, nameId: 'neu-7', email: 'neu@firma.test' }), s.relay));
    expect((await client(app, f.cookie).get('/api/me')).data.user.id).toBe(uid);
    // suspended via SCIM: no sign-in
    await app.request(`/scim/v2/Users/${uid}`, { method: 'PATCH', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/scim+json' }, body: JSON.stringify({ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'active', value: false }] }) });
    const s2 = await begin(`/saml/${pid}/login`);
    expect(await post(respond({ requestId: s2.requestId, acs, audience: entityId, nameId: 'neu-7' }), s2.relay)).toBe('/anmelden?providerError=1');
  });

  it('deaktivierter Anbieter startet keine Anmeldung', async () => {
    const cur = (await client(app, admin).get('/api/admin/identity-providers')).data.items[0];
    await client(app, admin).put('/api/admin/identity-providers', { opId: op(), id: pid, expectedVersion: cur.version, label: cur.label, protocol: 'saml', issuer: IDP, ssoUrl: cur.ssoUrl, certificate: cur.certificate, workspaceId: ws, enabled: false });
    expect((await begin(`/saml/${pid}/login`)).loc).toBe('/anmelden?providerError=1');
  });
});
