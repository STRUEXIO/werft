import { beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { db, schema as s } from '../src/platform/db/index.js';
import { localizeMail, type Mail } from '../src/platform/mail.js';
import { config } from '../src/app/config.js';

dbDescribe('Invitation link and conscious mailing', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, member: string;
  const a = () => client(app, admin);
  const jobs = async (email: string) => (await db.select().from(s.job)).filter(j => j.kind === 'mail' && (j.payload as any).to === email);
  const create = async (email: string, extra = {}) => {
    const r = await a().post('/api/workspaces/' + ws + '/invitations', { opId: op(), email, role: 'member', sendEmail: false, ...extra });
    expect(r.status, JSON.stringify(r.data)).toBe(201); return r.data;
  };
  beforeAll(async () => { await resetDatabase(); app = await makeApp(); ({ cookie: admin, workspaceId: ws } = await setupInstance(app)); member = (await inviteNewUser(app, admin, ws, 'mitglied@werft.test')).cookie; });
  it.each(['de', 'en'])('queues guest mail in the %s UI language with automatic profile language', async lang => {
    const email = 'guest-' + lang + '@werft.test';
    const project = await a().post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Mail ' + lang });
    expect(project.status).toBe(201);
    const response = await app.request('/api/projects/' + project.data.id + '/guests', {
      method: 'POST',
      headers: {
        cookie: admin, origin: 'http://localhost:3999', 'content-type': 'application/json',
        'x-werft-language': lang, 'accept-language': lang === 'de' ? 'en' : 'de',
      },
      body: JSON.stringify({ opId: op(), email, access: 'view', wholeProject: true }),
    });
    expect(response.status).toBe(201);
    const mail = await jobs(email);
    expect(mail).toHaveLength(1);
    const payload = mail[0]!.payload as Mail;
    expect(payload.lang).toBe(lang);
    const localized = await localizeMail(payload);
    expect(localized.subject).toBe(lang === 'de' ? 'Einladung zu „Mail de“' : 'Invitation to “Mail en”');
    expect(localized.lines[1]).toContain(lang === 'de' ? 'lädt dich als Gast' : 'invites you as a guest');
    expect(localized.button?.label).toBe(lang === 'de' ? 'Einladung annehmen' : 'Accept invitation');
  });
  it('uses the browser language for a separate send without a UI header', async () => {
    const email = 'browser@werft.test';
    const r = await create(email);
    const response = await app.request('/api/workspaces/' + ws + '/invitations/' + r.invitation.id + '/send', {
      method: 'POST',
      headers: { cookie: admin, origin: 'http://localhost:3999', 'content-type': 'application/json', 'accept-language': 'en-GB' },
      body: JSON.stringify({ opId: op(), token: r.acceptUrl.split('/').at(-1) }),
    });
    expect(response.status).toBe(200);
    expect(((await jobs(email))[0]!.payload as { lang?: string }).lang).toBe('en');
  });
  it('created without mail, sends the same link consciously and once upon repetition', async () => {
    const email = 'kopieren@werft.test', r = await create(email), token = r.acceptUrl.split('/').at(-1);
    expect(await jobs(email)).toHaveLength(0);
    const input = { opId: op(), token }, url = '/api/workspaces/' + ws + '/invitations/' + r.invitation.id + '/send';
    expect((await a().post(url, input)).data).toEqual({ queued: true });
    expect((await a().post(url, input)).status).toBe(200);
    const mail = await jobs(email); expect(mail).toHaveLength(1); expect((mail[0]!.payload as any).button.url).toBe(r.acceptUrl);
    expect(JSON.stringify(await db.select().from(s.operation))).not.toContain(token);
    expect(JSON.stringify(await db.select().from(s.event))).not.toContain(token);
    expect((await client(app).get('/api/invitations/' + token)).status).toBe(200);
  });
  it('Rejects non-administrators, third-party invitations, and false, expired and revoked tokens', async () => {
    const r = await create('rechte@werft.test'), token = r.acceptUrl.split('/').at(-1), url = '/api/workspaces/' + ws + '/invitations/' + r.invitation.id + '/send';
    expect((await client(app, member).post(url, { opId: op(), token })).status).toBe(403);
    expect((await a().post(url, { opId: op(), token: 'falsch'.repeat(6) })).status).toBe(404);
    const other = await create('fremd@werft.test');
    expect((await a().post(url, { opId: op(), token: other.acceptUrl.split('/').at(-1) })).status).toBe(404);
    await db.update(s.invitation).set({ expiresAt: new Date(0) }).where(eq(s.invitation.id, r.invitation.id));
    expect((await a().post(url, { opId: op(), token })).status).toBe(404);
    const otherUrl = '/api/workspaces/' + ws + '/invitations/' + other.invitation.id;
    await a().del(otherUrl, { opId: op() });
    expect((await a().post(otherUrl + '/send', { opId: op(), token: other.acceptUrl.split('/').at(-1) })).status).toBe(404);
    expect(await jobs('rechte@werft.test')).toHaveLength(0); expect(await jobs('fremd@werft.test')).toHaveLength(0);
  });
  it('Reports missing SMTP instead of faking a successful shipment', async () => {
    const r = await create('ohne-smtp@werft.test'), previous = process.env.WERFT_MAIL_CAPTURE, smtp = config.smtp;
    try { process.env.WERFT_MAIL_CAPTURE = '0'; config.smtp = null;
      const result = await a().post('/api/workspaces/' + ws + '/invitations/' + r.invitation.id + '/send', { opId: op(), token: r.acceptUrl.split('/').at(-1) });
      expect(result.status).toBe(422); expect(await jobs('ohne-smtp@werft.test')).toHaveLength(0);
    } finally { process.env.WERFT_MAIL_CAPTURE = previous; config.smtp = smtp; }
  });
  it('Existing API callers can still invite directly with mail', async () => {
    const email = 'bisher@werft.test';
    expect((await a().post('/api/workspaces/' + ws + '/invitations', { opId: op(), email })).status).toBe(201);
    expect(await jobs(email)).toHaveLength(1);
  });
});
