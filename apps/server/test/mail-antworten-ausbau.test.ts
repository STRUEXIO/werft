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
 * ADR 0220: Antworten per Mail auch auf Notizkommentare (im Faden), Datei-Rückmeldungen (als Antwort), Journaleinträge
 * (neue Kommentare am Eintrag) und aus der Zusammenfassung (Antworten-Link je Hinweis). Anhänge: an Aufgaben und
 * Gesprächen echte Anhänge, sonst in die Ablage („Per Mail“) mit Link; Gefährliches und fehlende Rechte nur genannt.
 */
dbDescribe('Antworten per Mail – Ausbau', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, member: ReturnType<typeof client>, guest: ReturnType<typeof client>;
  let ws: string, pid: string, memberId: string, adminCookie: string;
  const drain = async () => { const { runOneJob } = await import('../src/platform/jobs.js'); while (await runOneJob()) {} };
  const sent = async () => (await import('../src/platform/mail.js')).sentMails;
  const reset = async () => { (await sent()).length = 0; };
  const lastTo = async (to: string) => (await sent()).filter((m) => m.to === to).at(-1);
  const ingest = async (raw: string) => (await import('../src/modules/intake/mail.js')).ingestMail(raw);
  const head = (h: Record<string, string>) => Object.entries({ 'MIME-Version': '1.0', Date: new Date().toUTCString(), 'Message-ID': `<${randomUUID()}@client.test>`, Subject: 'Re', ...h }).map(([k, v]) => `${k}: ${v}`).join('\r\n');
  const mail = (h: Record<string, string>, body: string) => `${head({ 'Content-Type': 'text/plain; charset=utf-8', ...h })}\r\n\r\n${body}\r\n`;
  /** Mail mit Anhängen (multipart/mixed) */
  const withFiles = (h: Record<string, string>, body: string, files: { name: string; type: string; data: string }[]) => {
    const b = 'grenze42';
    const parts = [`--${b}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`, ...files.map((f) => `--${b}\r\nContent-Type: ${f.type}; name="${f.name}"\r\nContent-Disposition: attachment; filename="${f.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(f.data).toString('base64')}\r\n`)];
    return `${head({ 'Content-Type': `multipart/mixed; boundary="${b}"`, ...h })}\r\n\r\n${parts.join('')}--${b}--\r\n`;
  };
  const upload = (cookie: string, url: string, name: string, body: string) =>
    Promise.resolve(app.request(`${url}?opId=${op()}`, { method: 'POST', headers: { cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' }, body })).then(async (r) => ({ status: r.status, data: await r.json() }));
  const replyFor = async (to = 'franzi@werft.test') => (await lastTo(to))!.replyTo!;

  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId; adminCookie = setup.cookie; admin = client(app, setup.cookie);
    const m = await inviteNewUser(app, setup.cookie, ws, 'franzi@werft.test'); memberId = m.id; member = client(app, m.cookie);
    pid = (await admin.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'booking.MINT' })).data.id;
    await admin.post(`/api/projects/${pid}/members`, { opId: op(), userId: memberId });
    const p = (await admin.get(`/api/projects/${pid}`)).data;
    await admin.patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['talk', 'files', 'docs', 'journal'] } });
    const inv = await admin.post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'comment', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Karla Kundin', password: 'geheim-1234' });
    guest = client(app, cookieFrom(acc.res));
    const notify = (await admin.get('/api/admin/notify')).data;
    const rules = Object.fromEntries(Object.entries(notify.rules).map(([k, v]) => [k, { ...(v as object), email: 'instant' }]));
    expect((await admin.patch('/api/admin/notify', { opId: op(), expectedVersion: notify.version, patch: { rules } })).status).toBe(200);
    await drain();
  });

  it('Journal: Kommentare in der App – Hinweis an die Verfasserin, Gast mit „Kommentieren“, nicht im Freigabelink', async () => {
    await reset();
    const entry = randomUUID();
    expect((await member.post(`/api/projects/${pid}/journal`, { opId: op(), id: entry, title: 'Logo abgestimmt', kind: 'decision', occurredOn: '2026-11-20', areaId: null, body: 'Variante B', bodyDoc: null, attachmentIds: [] })).status).toBe(201);
    const c = await admin.post(`/api/journal/${entry}/comments`, { opId: op(), id: randomUUID(), body: 'Bitte noch die Farbe festhalten.' });
    expect(c.status).toBe(201);
    expect((await guest.post(`/api/journal/${entry}/comments`, { opId: op(), id: randomUUID(), body: 'Danke!' })).status).toBe(201);
    expect((await member.get(`/api/journal/${entry}/comments`)).data.items.map((x: { body: string }) => x.body)).toEqual(['Bitte noch die Farbe festhalten.', 'Danke!']);
    // fremden Kommentar darf nur die Leitung entfernen
    expect((await guest.del(`/api/journal/${entry}/comments/${c.data.id}`, { opId: op() })).status).toBe(403);
    await drain();
    const m = (await lastTo('franzi@werft.test'))!;
    expect(m.lines[1]).toContain('Journaleintrag „Logo abgestimmt“');
    expect(m.replyTo).toMatch(/^eingang\+r[0-9a-f]{24}@werft\.test$/);
    expect(m.note).toContain('Kommentar am Journaleintrag');
    // Antwort per Mail → Kommentar am Eintrag
    expect(await ingest(mail({ From: 'franzi@werft.test', To: m.replyTo! }, 'Ist ergänzt: Orange #c2410c.\n\n> Bitte noch die Farbe festhalten.'))).toBe('reply');
    const items = (await admin.get(`/api/journal/${entry}/comments`)).data.items as { body: string; authorId: string }[];
    expect(items.at(-1)).toMatchObject({ body: 'Ist ergänzt: Orange #c2410c.', authorId: memberId });
    // Freigabelink zeigt keine Kommentare
    const share = await admin.post(`/api/projects/${pid}/shares`, { opId: op(), kind: 'journal', targetId: pid });
    expect(share.status).toBe(201);
    const pub = await client(app).get(`/api${new URL(share.data.url).pathname}/journal`);
    expect(pub.status).toBe(200);
    expect(JSON.stringify(pub.data)).toContain('Logo abgestimmt');
    expect(JSON.stringify(pub.data)).not.toContain('Orange #c2410c');
  });

  it('Notizkommentar: Antwort landet im selben Faden', async () => {
    await reset();
    const page = (await member.post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Konzept' })).data;
    const root = randomUUID();
    await admin.post(`/api/pages/${page.id}/comments`, { opId: op(), id: root, body: 'Kapitel 2 fehlt', quote: 'Einleitung' });
    await drain();
    const m = (await lastTo('franzi@werft.test'))!;
    expect(m.note).toContain('Kommentar an der Notiz');
    expect(await ingest(mail({ From: 'franzi@werft.test', To: m.replyTo! }, 'Kommt morgen.'))).toBe('reply');
    const list = (await admin.get(`/api/pages/${page.id}/comments`)).data;
    const all = (Array.isArray(list) ? list : list.items) as { body: string; threadId: string; authorId: string }[];
    expect(all.find((x) => x.body === 'Kommt morgen.')).toMatchObject({ threadId: root, authorId: memberId });
  });

  it('Datei-Rückmeldung: Antwort wird Antwort auf die Rückmeldung; Anhang geht in die Ablage „Per Mail“', async () => {
    await reset();
    const up = await upload(adminCookie, `/api/projects/${pid}/files`, 'Flyer.txt', 'Fassung eins');
    expect(up.status).toBe(201);
    const fid = up.data.file.id;
    // Rückmeldung an die Datei von Franzi → Hinweis an Ada (Ablegerin); Ada antwortet → Hinweis an Franzi
    const fb = (await member.post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Logo größer' })).data;
    await admin.post(`/api/files/${fid}/comments`, { opId: op(), id: randomUUID(), body: 'Wie groß?', parentId: fb.id });
    await drain();
    const replyTo = await replyFor();
    expect(await ingest(withFiles({ From: 'franzi@werft.test', To: replyTo }, 'Etwa doppelt so groß, siehe Skizze.', [{ name: 'Skizze.png', type: 'image/png', data: 'PNG-Daten' }, { name: 'virus.exe', type: 'application/octet-stream', data: 'MZ' }]))).toBe('reply');
    const comments = (await admin.get(`/api/files/${fid}/comments`)).data;
    const list = (Array.isArray(comments) ? comments : comments.items) as { body: string; parentId: string | null; authorId: string }[];
    const mine = list.find((x) => x.authorId === memberId && x.parentId === fb.id && x.body.startsWith('Etwa doppelt'))!;
    expect(mine.body).toContain('In der Ablage (Ordner „Per Mail“):\n- Skizze.png: http');
    expect(mine.body).toContain('(Nicht übernommen: virus.exe)');
    const root = (await admin.get(`/api/projects/${pid}/files`)).data;
    const folder = (root.folders as { id: string; name: string }[]).find((f) => f.name === 'Per Mail')!;
    expect(folder).toBeTruthy();
    const inFolder = (await admin.get(`/api/projects/${pid}/files?folder=${folder.id}`)).data.files as { name: string }[];
    expect(inFolder.map((f) => f.name)).toContain('Skizze.png');
  });

  it('Aufgabe: Anhang wird Anhang der Aufgabe; Gast ohne Bearbeiten → nur genannt', async () => {
    await reset();
    const task = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Druckdaten' })).data;
    await member.put(`/api/tasks/${task.id}/follow`, { opId: op(), on: true });
    await guest.put(`/api/tasks/${task.id}/follow`, { opId: op(), on: true });
    await admin.post(`/api/tasks/${task.id}/comments`, { opId: op(), body: 'Bitte PDF schicken' });
    await drain();
    expect(await ingest(withFiles({ From: 'franzi@werft.test', To: await replyFor() }, 'Anbei.', [{ name: 'Druck.pdf', type: 'application/pdf', data: '%PDF-1.4' }]))).toBe('reply');
    const att = (await admin.get(`/api/tasks/${task.id}/attachments`)).data;
    expect((Array.isArray(att) ? att : att.items).map((a: { name: string }) => a.name)).toEqual(['Druck.pdf']);
    let cs = (await admin.get(`/api/tasks/${task.id}/comments`)).data.items as { body: string }[];
    expect(cs.at(-1)!.body).toBe('Anbei.\n\nAngehängt: Druck.pdf');
    expect(await ingest(withFiles({ From: 'kunde@extern.test', To: await replyFor('kunde@extern.test') }, 'Von mir auch.', [{ name: 'Logo.pdf', type: 'application/pdf', data: '%PDF-1.4' }]))).toBe('reply');
    cs = (await admin.get(`/api/tasks/${task.id}/comments`)).data.items;
    expect(cs.at(-1)!.body).toBe('Von mir auch.\n\n(Nicht übernommen: Logo.pdf)');
    expect(((await admin.get(`/api/tasks/${task.id}/attachments`)).data.items ?? (await admin.get(`/api/tasks/${task.id}/attachments`)).data).length).toBe(1);
  });

  it('Thema: Anhänge am Beitrag; doppelte Zustellung legt nichts doppelt ab', async () => {
    await reset();
    const topic = randomUUID();
    await member.post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Fotos', body: 'Wer hat Bilder?' });
    await admin.post(`/api/topics/${topic}/posts`, { opId: op(), id: randomUUID(), body: 'Ich suche.' });
    await drain();
    const raw = withFiles({ From: 'franzi@werft.test', To: await replyFor() }, 'Hier zwei.', [{ name: 'a.jpg', type: 'image/jpeg', data: 'JPG1' }, { name: 'b.jpg', type: 'image/jpeg', data: 'JPG2' }]);
    expect(await ingest(raw)).toBe('reply');
    expect(await ingest(raw)).toBe('reply');
    const posts = (await admin.get(`/api/topics/${topic}`)).data.posts as { body: string; attachments: { name: string }[] }[];
    const mine = posts.filter((p) => p.body === 'Hier zwei.');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.attachments.map((a) => a.name).sort()).toEqual(['a.jpg', 'b.jpg']);
  });

  it('Zusammenfassung: je Hinweis „Öffnen“ und „Antworten“ (mailto mit eigener Adresse)', async () => {
    await reset();
    const notify = (await member.get('/api/me/notify')).data;
    const overrides = Object.fromEntries(Object.keys(notify.effective).map((k) => [k, { email: 'digest' }]));
    await member.patch('/api/me/notify', { opId: op(), expectedVersion: notify.version, patch: { overrides } });
    const task = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Rechnung prüfen' })).data;
    await member.put(`/api/tasks/${task.id}/follow`, { opId: op(), on: true });
    await admin.post(`/api/tasks/${task.id}/comments`, { opId: op(), body: 'Betrag stimmt nicht' });
    await drain();
    const { runDigests } = await import('../src/modules/notifications/personal.js');
    // Zeitpunkt der Zusammenfassung: kurz nach jetzt, frühestens 8 Uhr – „morgen 8 Uhr“ ließ zwischen 0 und 8 Uhr die eben
    // erzeugten Hinweise aus dem Tagesfenster fallen (Test scheiterte nur frühmorgens)
    const at = new Date(Date.now() + 60_000); if (at.getHours() < 8) at.setHours(8, 0, 0, 0);
    await runDigests(at);
    await drain();
    const d = (await lastTo('franzi@werft.test'))!;
    const item = d.items!.find((i) => i.text.includes('Rechnung prüfen'))!;
    expect(item.url).toMatch(new RegExp(`aufgabe=${task.id}`));
    expect(item.reply).toMatch(/^mailto:eingang\+r[0-9a-f]{24}@werft\.test\?subject=Re%3A%20Rechnung%20pr%C3%BCfen$/);
    const to = decodeURIComponent(item.reply!.slice(7).split('?')[0]!);
    expect(await ingest(mail({ From: 'franzi@werft.test', To: to }, 'Ich kläre das.'))).toBe('reply');
    const cs = (await admin.get(`/api/tasks/${task.id}/comments`)).data.items as { body: string }[];
    expect(cs.at(-1)!.body).toBe('Ich kläre das.');
    const { render } = await import('../src/platform/mail.js');
    expect(render(d).html).toContain('>Antworten</a>');
  });
});
