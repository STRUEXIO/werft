import { beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { db, schema as s } from '../src/platform/db/index.js';
import { config } from '../src/app/config.js';

dbDescribe('Einladungslink und bewusster Mailversand', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: string, ws: string, member: string;
  const a = () => client(app, admin);
  const jobs = async (email: string) => (await db.select().from(s.job)).filter(j => j.kind === 'mail' && (j.payload as any).to === email);
  const create = async (email: string, extra = {}) => {
    const r = await a().post('/api/workspaces/' + ws + '/invitations', { opId: op(), email, role: 'member', sendEmail: false, ...extra });
    expect(r.status, JSON.stringify(r.data)).toBe(201); return r.data;
  };
  beforeAll(async () => { await resetDatabase(); app = await makeApp(); ({ cookie: admin, workspaceId: ws } = await setupInstance(app)); member = (await inviteNewUser(app, admin, ws, 'mitglied@werft.test')).cookie; });
  it('erstellt ohne Mail, versendet denselben Link bewusst und bei Wiederholung genau einmal', async () => {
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
  it('weist Nichtadministratoren, fremde Einladungen sowie falsche, abgelaufene und widerrufene Tokens ab', async () => {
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
  it('meldet fehlendes SMTP statt einen erfolgreichen Versand vorzutäuschen', async () => {
    const r = await create('ohne-smtp@werft.test'), previous = process.env.WERFT_MAIL_CAPTURE, smtp = config.smtp;
    try { process.env.WERFT_MAIL_CAPTURE = '0'; config.smtp = null;
      const result = await a().post('/api/workspaces/' + ws + '/invitations/' + r.invitation.id + '/send', { opId: op(), token: r.acceptUrl.split('/').at(-1) });
      expect(result.status).toBe(422); expect(await jobs('ohne-smtp@werft.test')).toHaveLength(0);
    } finally { process.env.WERFT_MAIL_CAPTURE = previous; config.smtp = smtp; }
  });
  it('bestehende API-Aufrufer können weiterhin direkt mit Mail einladen', async () => {
    const email = 'bisher@werft.test';
    expect((await a().post('/api/workspaces/' + ws + '/invitations', { opId: op(), email })).status).toBe(201);
    expect(await jobs(email)).toHaveLength(1);
  });
});
