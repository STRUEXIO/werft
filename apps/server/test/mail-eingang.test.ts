import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

// Mail-Eingang für diese Testdatei einrichten (vor dem Laden der Konfiguration)
vi.hoisted(() => {
  process.env.IMAP_HOST = 'imap.invalid';
  process.env.IMAP_USER = 'eingang';
  process.env.IMAP_PASSWORD = 'x';
  process.env.WERFT_INTAKE_ADDRESS = 'eingang@werft.test';
});

type User = { cookie: string; id: string };

/**
 * Mail-Eingang (G04, ADR 0065): Plus-Adresse je Projekt, Message-ID als Zustell-ID, Thread über In-Reply-To/References,
 * abgeschlossener Vorgang wird nicht wieder geöffnet, Abwesenheit und Rückläufer gesondert, Anhänge sicher, nicht
 * Zuordenbares in Quarantäne, Rechte wie der Eingang.
 */
dbDescribe('Mail-Eingang', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let address: string;
  const as = (u: User) => client(app, u.cookie);
  const ingest = async (raw: string) => (await import('../src/modules/intake/mail.js')).ingestMail(raw);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* alle */
    }
  };
  const mail = (h: Record<string, string>, body: string) =>
    Object.entries({ 'MIME-Version': '1.0', 'Content-Type': 'text/plain; charset=utf-8', Date: new Date().toUTCString(), ...h })
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n') + `\r\n\r\n${body}\r\n`;
  const items = async () => (await as(ana).get(`/api/projects/${pid}/intake?state=`)).data.items as { id: string; subject: string; state: string; needsReply: boolean; source: string; senderEmail: string }[];
  const all = async () => [...(await items()), ...((await as(ana).get(`/api/projects/${pid}/intake?state=spam`)).data.items as [])];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Service' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Karla Kundin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gast = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('Kanal: nur die Leitung richtet die Adresse ein; Plus-Adresse je Projekt', async () => {
    expect((await as(ben).get(`/api/projects/${pid}/intake/channel`)).status).toBe(403);
    expect((await as(gast).get(`/api/projects/${pid}/intake/channel`)).status).toBe(404);
    const before = (await as(ana).get(`/api/projects/${pid}/intake/channel`)).data;
    expect(before).toMatchObject({ configured: true, address: null, state: null });
    const r = await as(ana).put(`/api/projects/${pid}/intake/channel`, { opId: op(), state: 'open' });
    expect(r.status).toBe(200);
    address = r.data.address;
    expect(address).toMatch(/^eingang\+[0-9a-f]{20}@werft\.test$/);
  });

  it('neue Mail → Vorgang; doppelte Zustellung → kein zweiter; HTML nur als Text', async () => {
    const raw = mail({ From: 'Tom Lehrer <tom@schule.test>', To: address, Subject: 'Drucker defekt', 'Message-ID': '<a1@schule.test>' }, 'Der Drucker im Raum 3 druckt nicht.');
    expect(await ingest(raw)).toBe('stored');
    expect(await ingest(raw)).toBe('duplicate');
    const list = await items();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ subject: 'Drucker defekt', source: 'mail', senderEmail: 'tom@schule.test', state: 'new' });
    const n = (await as(ana).get('/api/notifications')).data.items;
    expect(n.some((x: { kind: string; intakeId: string }) => x.kind === 'intake' && x.intakeId === list[0]!.id)).toBe(true);
    const html = ['MIME-Version: 1.0', `From: eva@example.test`, `To: ${address}`, 'Subject: Nur HTML', 'Message-ID: <h1@example.test>', 'Content-Type: text/html; charset=utf-8', '', '<p>Hallo <b>Team</b></p><script>alert(1)</script>'].join('\r\n');
    expect(await ingest(html)).toBe('stored');
    const h = (await items()).find((x) => x.subject === 'Nur HTML')!;
    const body = (await as(ana).get(`/api/intake/${h.id}`)).data.messages[0].body as string;
    expect(body).toContain('Hallo');
    expect(body).not.toMatch(/<\/?(p|b|script)/);
  });

  it('Antwort geht mit Antwortadresse raus; Rückantwort landet im selben Vorgang und öffnet einen abgeschlossenen nicht', async () => {
    const it0 = (await items()).find((x) => x.subject === 'Drucker defekt')!;
    const { sentMails } = await import('../src/platform/mail.js');
    sentMails.length = 0;
    const out = await as(ana).post(`/api/intake/${it0.id}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Ist er eingeschaltet?' });
    expect(out.status).toBe(201);
    await drain();
    const sent = sentMails.find((m) => m.to === 'tom@schule.test')!;
    expect(sent).toMatchObject({ replyTo: address, inReplyTo: '<a1@schule.test>' });
    const d = (await as(ana).get(`/api/intake/${it0.id}`)).data;
    await as(ana).patch(`/api/intake/${it0.id}`, { opId: op(), expectedVersion: d.item.version, patch: { state: 'closed', result: 'Rückfrage gestellt' } });
    const reply = mail({ From: 'tom@schule.test', To: address, Subject: 'AW: Drucker defekt', 'Message-ID': '<a2@schule.test>', 'In-Reply-To': sent.messageId!, References: `<a1@schule.test> ${sent.messageId}` }, 'Ja, ist an.');
    expect(await ingest(reply)).toBe('thread');
    const after = (await as(ana).get(`/api/intake/${it0.id}`)).data;
    expect(after.item).toMatchObject({ state: 'closed', needsReply: true });
    expect(after.messages.map((m: { direction: string }) => m.direction)).toEqual(['in', 'out', 'in']);
    // Abwesenheitsnotiz im Thread: kein Rückfragebedarf
    await as(ana).patch(`/api/intake/${it0.id}`, { opId: op(), expectedVersion: after.item.version, patch: { needsReply: false } });
    const ooo = mail({ From: 'tom@schule.test', To: address, Subject: 'Automatische Antwort: Drucker defekt', 'Message-ID': '<a3@schule.test>', 'In-Reply-To': sent.messageId!, 'Auto-Submitted': 'auto-replied' }, 'Ich bin bis Montag nicht da.');
    expect(await ingest(ooo)).toBe('thread');
    const x = (await as(ana).get(`/api/intake/${it0.id}`)).data;
    expect(x.item.needsReply).toBe(false);
    expect(x.messages.at(-1)).toMatchObject({ auto: true });
    // Rückläufer markiert die Antwort als nicht zugestellt – kein neuer Vorgang
    const bounce = mail({ From: 'MAILER-DAEMON@schule.test', To: address, Subject: 'Undelivered Mail', 'Message-ID': '<b1@schule.test>', References: sent.messageId! }, `Zustellung fehlgeschlagen für ${sent.messageId}`);
    const count = (await all()).length;
    expect(await ingest(bounce)).toBe('bounce');
    expect((await all()).length).toBe(count);
    const y = (await as(ana).get(`/api/intake/${it0.id}`)).data;
    expect(y.messages.find((m: { direction: string }) => m.direction === 'out').delivery).toBe('failed');
  });

  it('Anhänge: erlaubte gespeichert (Download nur für Berechtigte, nosniff), ausführbare nur genannt', async () => {
    const b = 'XyZ';
    const raw = [
      'MIME-Version: 1.0',
      'From: eva@example.test',
      `To: ${address}`,
      'Subject: Unterlagen',
      'Message-ID: <att1@example.test>',
      `Content-Type: multipart/mixed; boundary="${b}"`,
      '',
      `--${b}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Anbei die Unterlagen.',
      `--${b}`,
      'Content-Type: application/pdf; name="angebot.pdf"',
      'Content-Disposition: attachment; filename="angebot.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('%PDF-1.4 test').toString('base64'),
      `--${b}`,
      'Content-Type: application/octet-stream; name="tool.exe"',
      'Content-Disposition: attachment; filename="tool.exe"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('MZ').toString('base64'),
      `--${b}--`,
      '',
    ].join('\r\n');
    expect(await ingest(raw)).toBe('stored');
    const item = (await items()).find((x) => x.subject === 'Unterlagen')!;
    const d = (await as(ana).get(`/api/intake/${item.id}`)).data;
    const m = d.messages[0];
    expect(m.attachments).toEqual([expect.objectContaining({ name: 'angebot.pdf', size: 13 })]);
    expect(m.body).toContain('Anhänge nicht übernommen: tool.exe');
    const dl = await Promise.resolve(app.request(`/api/intake-attachments/${m.attachments[0].id}`, { headers: { cookie: ana.cookie } }));
    expect(dl.status).toBe(200);
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dl.headers.get('content-disposition')).toContain('attachment');
    expect(await dl.text()).toBe('%PDF-1.4 test');
    const g = await Promise.resolve(app.request(`/api/intake-attachments/${m.attachments[0].id}`, { headers: { cookie: gast.cookie } }));
    expect(g.status).toBe(404);
  });

  it('unbekannte oder pausierte Adresse: Quarantäne, kein Vorgang; Gäste erfahren nichts', async () => {
    const count = (await all()).length;
    expect(await ingest(mail({ From: 'x@example.test', To: 'eingang+0000000000000000dead@werft.test', Subject: 'Falsch', 'Message-ID': '<q1@example.test>' }, 'x'))).toBe('unrouted');
    expect(await ingest(mail({ From: 'x@example.test', To: 'jemand@anders.test', Subject: 'Fremd', 'Message-ID': '<q2@example.test>' }, 'x'))).toBe('unrouted');
    await as(ana).put(`/api/projects/${pid}/intake/channel`, { opId: op(), state: 'paused' });
    const paused = mail({ From: 'x@example.test', To: address, Subject: 'Später', 'Message-ID': '<q3@example.test>' }, 'x');
    expect(await ingest(paused)).toBe('paused');
    expect((await all()).length).toBe(count);
    const { db, schema } = await import('../src/platform/db/index.js');
    const q = await db.select().from(schema.intakeQuarantine);
    expect(q.map((r) => r.reason).sort()).toEqual(['paused', 'unrouted', 'unrouted']);
    // wieder offen: die liegengebliebene Mail wird beim nächsten Abruf angenommen
    await as(ana).put(`/api/projects/${pid}/intake/channel`, { opId: op(), state: 'open' });
    expect(await ingest(paused)).toBe('stored');
    expect((await as(gast).get(`/api/projects/${pid}/intake`)).status).toBe(404);
    expect((await as(gast).get('/api/notifications')).data.items.some((n: { kind: string }) => n.kind === 'intake')).toBe(false);
  });

  it('Plus-Adresse: nur passende Domain und lokaler Teil', async () => {
    const { routeToken } = await import('../src/modules/intake/mail.js');
    expect(routeToken(['Eingang+ABCDEF0123@Werft.Test'], 'eingang@werft.test')).toBe('abcdef0123');
    expect(routeToken(['eingang+abcdef0123@andere.test'], 'eingang@werft.test')).toBeNull();
    expect(routeToken(['service+abcdef0123@werft.test'], 'eingang@werft.test')).toBeNull();
    expect(routeToken(['"Team" <eingang+abcdef0123@werft.test>'], 'eingang@werft.test')).toBe('abcdef0123');
  });
});
