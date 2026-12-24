import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

vi.hoisted(() => {
  process.env.IMAP_HOST = 'imap.invalid';
  process.env.IMAP_USER = 'eingang';
  process.env.IMAP_PASSWORD = 'x';
  process.env.WERFT_INTAKE_ADDRESS = 'eingang@werft.test';
});

/**
 * ADR 0218: Auf Benachrichtigungs-Mails antworten – Antwortadresse mit Einmal-Token je Mail; nur die Empfängerin darf
 * antworten, mit denselben Rechten wie in der App; Zitat und Signatur fallen weg; dieselbe Mail zweimal = ein Kommentar.
 */
dbDescribe('Antworten per Mail auf Benachrichtigungen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, member: ReturnType<typeof client>, guest: ReturnType<typeof client>;
  let ws: string, pid: string, taskId: string, memberId: string;
  const drain = async () => { const { runOneJob } = await import('../src/platform/jobs.js'); while (await runOneJob()) {} };
  const sent = async () => (await import('../src/platform/mail.js')).sentMails;
  const reset = async () => { (await sent()).length = 0; };
  const lastTo = async (to: string) => (await sent()).filter((m) => m.to === to).at(-1);
  const ingest = async (raw: string) => (await import('../src/modules/intake/mail.js')).ingestMail(raw);
  const mail = (h: Record<string, string>, body: string) =>
    Object.entries({ 'MIME-Version': '1.0', 'Content-Type': 'text/plain; charset=utf-8', Date: new Date().toUTCString(), 'Message-ID': `<${randomUUID()}@client.test>`, ...h })
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n') + `\r\n\r\n${body}\r\n`;
  const comments = async () => (await admin.get(`/api/tasks/${taskId}/comments`)).data.items as { body: string; authorId: string }[];

  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId; admin = client(app, setup.cookie);
    const m = await inviteNewUser(app, setup.cookie, ws, 'franzi@werft.test'); memberId = m.id; member = client(app, m.cookie);
    pid = (await admin.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'booking.MINT' })).data.id;
    await admin.post(`/api/projects/${pid}/members`, { opId: op(), userId: memberId });
    const p = (await admin.get(`/api/projects/${pid}`)).data;
    await admin.patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['talk'] } });
    taskId = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Logo prüfen' })).data.id;
    const inv = await admin.post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Karla Kundin', password: 'geheim-1234' });
    guest = client(app, cookieFrom(acc.res));
    const notify = (await admin.get('/api/admin/notify')).data;
    const rules = Object.fromEntries(Object.entries(notify.rules).map(([k, v]) => [k, { ...(v as object), email: 'instant' }]));
    expect((await admin.patch('/api/admin/notify', { opId: op(), expectedVersion: notify.version, patch: { rules } })).status).toBe(200);
    await member.put(`/api/tasks/${taskId}/follow`, { opId: op(), on: true });
    await guest.put(`/api/tasks/${taskId}/follow`, { opId: op(), on: true });
    await drain();
  });

  it('Mail zu einem Kommentar trägt eine eigene Antwortadresse und den Hinweis', async () => {
    await reset();
    await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Neues Logo ist oben.' });
    await drain();
    const m = (await lastTo('franzi@werft.test'))!;
    expect(m.replyTo).toMatch(/^eingang\+r[0-9a-f]{24}@werft\.test$/);
    expect(m.note).toContain('Antworte einfach auf diese Mail');
    const { render } = await import('../src/platform/mail.js');
    expect(render(m).text.split('\n')[0]).toBe('–– Bitte oberhalb dieser Zeile antworten ––');
    // jede Mail ihr eigenes Token
    expect((await lastTo('kunde@extern.test'))!.replyTo).not.toBe(m.replyTo);
  });

  it('Antwort → Kommentar ohne Zitat und Signatur; doppelte Zustellung → nur einer', async () => {
    await reset();
    await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Passt die Farbe?' });
    await drain();
    const replyTo = (await lastTo('franzi@werft.test'))!.replyTo!;
    const raw = mail(
      { From: 'Franzi <Franzi@werft.test>', To: replyTo, Subject: 'Re: …', 'In-Reply-To': '<x@werft>' },
      'Ja, passt so.\nBitte noch etwas größer.\n\n-- \nFranzi\n\nAm Mo., 23. Nov. 2026 um 10:00 schrieb Werft <eingang@werft.test>:\n> –– Bitte oberhalb dieser Zeile antworten ––\n> Passt die Farbe?',
    );
    expect(await ingest(raw)).toBe('reply');
    expect(await ingest(raw)).toBe('reply');
    const mine = (await comments()).filter((c) => c.authorId === memberId);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.body).toBe('Ja, passt so.\nBitte noch etwas größer.');
    // Die anderen Folgenden werden benachrichtigt wie bei einem Kommentar in der App
    await drain();
    expect((await lastTo('kunde@extern.test'))!.quote).toBe('Ja, passt so.\nBitte noch etwas größer.');
  });

  it('fremder Absender, unbekanntes Token, Abwesenheitsnotiz → nichts', async () => {
    await reset();
    await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Noch eine Frage' });
    await drain();
    const replyTo = (await lastTo('franzi@werft.test'))!.replyTo!;
    const before = (await comments()).length;
    expect(await ingest(mail({ From: 'boese@extern.test', To: replyTo, Subject: 'Re' }, 'Spam'))).toBe('reply_rejected');
    expect(await ingest(mail({ From: 'franzi@werft.test', To: 'eingang+r000000000000000000000000@werft.test', Subject: 'Re' }, 'Hallo'))).toBe('reply_rejected');
    expect(await ingest(mail({ From: 'franzi@werft.test', To: replyTo, Subject: 'Abwesenheitsnotiz', 'Auto-Submitted': 'auto-replied' }, 'Bin im Urlaub'))).toBe('loop');
    expect((await comments()).length).toBe(before);
    // Absender einer fremden Mail erfährt nichts
    expect((await sent()).filter((m) => m.to === 'boese@extern.test')).toHaveLength(0);
  });

  it('Gast mit Stufe „Ansehen“ darf nicht kommentieren → abgelehnt, Hinweis an die eigene Adresse', async () => {
    await reset();
    await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Für Karla' });
    await drain();
    const replyTo = (await lastTo('kunde@extern.test'))!.replyTo!;
    expect(replyTo).toBeTruthy();
    const before = (await comments()).length;
    expect(await ingest(mail({ From: 'kunde@extern.test', To: replyTo, Subject: 'Re' }, 'Danke!'))).toBe('reply_rejected');
    expect((await comments()).length).toBe(before);
    await drain();
    const info = (await lastTo('kunde@extern.test'))!;
    expect(info.subject).toBe('Deine Antwort per Mail wurde nicht übernommen');
    expect(info.lines.join(' ')).toContain('Mit deinem Zugang darfst du hier nicht antworten');
  });

  it('Thema → Antwort im Thema; Projektchat → Chatnachricht', async () => {
    await reset();
    const topic = randomUUID();
    await member.post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Druckfreigabe', body: 'Wann?' });
    await admin.post(`/api/topics/${topic}/posts`, { opId: op(), id: randomUUID(), body: 'Morgen früh.' });
    await drain();
    let replyTo = (await lastTo('franzi@werft.test'))!.replyTo!;
    expect((await lastTo('franzi@werft.test'))!.note).toContain('im Thema');
    expect(await ingest(mail({ From: 'franzi@werft.test', To: replyTo, Subject: 'Re' }, 'Super, danke!\n\nGesendet von meinem iPhone'))).toBe('reply');
    const posts = (await admin.get(`/api/topics/${topic}`)).data.posts as { body: string; authorId: string }[];
    expect(posts.at(-1)).toMatchObject({ body: 'Super, danke!', authorId: memberId });

    await reset();
    await admin.post(`/api/projects/${pid}/chat`, { opId: op(), id: randomUUID(), body: `<@${memberId}> kurz drüberschauen?` });
    await drain();
    replyTo = (await lastTo('franzi@werft.test'))!.replyTo!;
    expect(await ingest(mail({ From: 'franzi@werft.test', To: replyTo, Subject: 'Re' }, 'Mach ich.\n\nVon: Werft <eingang@werft.test>\nGesendet: Montag\nAn: Franzi\nBetreff: …\n\nkurz drüberschauen?'))).toBe('reply');
    const chat = (await admin.get(`/api/projects/${pid}/chat`)).data.items as { body: string; authorId: string }[];
    expect(chat.some((c) => c.body === 'Mach ich.' && c.authorId === memberId)).toBe(true);
  });

  it('Textbereinigung: übliche Zitatformen', async () => {
    const { replyText } = await import('../src/modules/notifications/mailReply.js');
    expect(replyText('Oben\n\n-----Ursprüngliche Nachricht-----\nVon: x')).toBe('Oben');
    expect(replyText('Oben\n\nOn Mon, Nov 23, 2026 at 10:00 AM Werft <eingang@werft.test>\nwrote:\n> alt')).toBe('Oben');
    expect(replyText('Oben\n________________________________\nFrom: Werft')).toBe('Oben');
    expect(replyText('Zeile 1\n\n\n\nZeile 2   ')).toBe('Zeile 1\n\nZeile 2');
    expect(replyText('> nur Zitat')).toBe('');
  });

  it('nach Entzug des Zugangs → abgelehnt', async () => {
    await reset();
    await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body: 'Letzte Runde' });
    await drain();
    const replyTo = (await lastTo('franzi@werft.test'))!.replyTo!;
    const before = (await comments()).length;
    expect((await admin.del(`/api/projects/${pid}/members/${memberId}`, { opId: op() })).status).toBeLessThan(300);
    expect(await ingest(mail({ From: 'franzi@werft.test', To: replyTo, Subject: 'Re' }, 'Ok'))).toBe('reply_rejected');
    expect((await comments()).length).toBe(before);
  });
});
