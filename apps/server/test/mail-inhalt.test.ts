import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0217: Benachrichtigungs-Mails mit vollem Inhalt und Gestaltung Projekt → Arbeitsgruppe → Instanz */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
dbDescribe('Benachrichtigungs-Mails mit Inhalt und Gestaltung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, member: ReturnType<typeof client>, ws: string, pid: string, taskId: string, memberId: string;
  const drain = async () => { const { runOneJob } = await import('../src/platform/jobs.js'); while (await runOneJob()) {} };
  const mails = async () => { const { sentMails } = await import('../src/platform/mail.js'); return sentMails.filter((m) => m.to === 'franzi@werft.test'); };
  const reset = async () => { const { sentMails } = await import('../src/platform/mail.js'); sentMails.length = 0; };
  const last = async () => (await mails()).at(-1)!;
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp(); const setup = await setupInstance(app); ws = setup.workspaceId; admin = client(app, setup.cookie);
    const m = await inviteNewUser(app, setup.cookie, ws, 'franzi@werft.test'); memberId = m.id; member = client(app, m.cookie);
    pid = (await admin.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'booking.MINT' })).data.id;
    await admin.post(`/api/projects/${pid}/members`, { opId: op(), userId: memberId });
    const p = (await admin.get(`/api/projects/${pid}`)).data;
    await admin.patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['talk', 'files'] } });
    taskId = (await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Logo: Aktueller Stand', dueDate: '2026-12-01' })).data.id;
    // Alle Anlässe sofort per Mail
    const notify = (await admin.get('/api/admin/notify')).data;
    const rules = Object.fromEntries(Object.entries(notify.rules).map(([k, v]) => [k, { ...(v as object), email: 'instant' }]));
    expect((await admin.patch('/api/admin/notify', { opId: op(), expectedVersion: notify.version, patch: { rules } })).status).toBe(200);
    await member.put(`/api/tasks/${taskId}/follow`, { opId: op(), on: true });
    await drain();
  });

  it('Kommentar: voller Text mit Namen und Protokollangaben', async () => {
    await reset();
    const body = `Hallo <@${memberId}>, hier der aktuelle Stand.\nBitte bis Freitag prüfen – Farben wie besprochen.`;
    expect((await admin.post(`/api/tasks/${taskId}/comments`, { opId: op(), body, protocol: { kind: 'test', expectation: 'Logo erscheint oben links', result: 'Logo zu klein', expectationDoc: null, resultDoc: null, status: 'failed' } })).status).toBe(201);
    await drain();
    const m = await last();
    expect(m.subject).toBe('Ada Admin hat dich erwähnt: Logo: Aktueller Stand · booking.MINT');
    expect(m.lines).toEqual(['Hallo franzi,', 'Ada Admin hat dich erwähnt – Aufgabe „Logo: Aktueller Stand“ · booking.MINT']);
    expect(m.quote).toContain('Hallo @franzi, hier der aktuelle Stand.\nBitte bis Freitag prüfen');
    expect(m.quote).toContain('Erwartetes Ergebnis:\nLogo erscheint oben links');
    expect(m.quote).toContain('Beobachtung:\nLogo zu klein');
    expect(m.facts).toEqual(expect.arrayContaining([['Art', 'Testschritt'], ['Prüfstatus', 'Fehler gefunden']]));
    expect(m.brand).toEqual({ projectId: pid, workspaceId: ws, name: 'booking.MINT' });
    expect(JSON.stringify(m)).not.toContain(memberId);
  });

  it('Zuweisung: Angaben der Aufgabe und Beschreibung', async () => {
    await reset();
    const t = await admin.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Impressum anpassen', dueDate: '2026-12-05', priority: 2, assigneeIds: [memberId] });
    expect(t.status).toBe(201);
    await drain();
    const m = await last();
    expect(m.lines[1]).toBe('Ada Admin hat dir eine Aufgabe zugewiesen – Aufgabe „Impressum anpassen“ · booking.MINT');
    expect(m.facts).toEqual(expect.arrayContaining([['Termin', '05.12.2026'], ['Priorität', 'Hoch'], ['Zuständig', 'franzi']]));
  });

  it('Gesprächsbeitrag: voller Text', async () => {
    await reset();
    const topic = randomUUID();
    await member.post(`/api/projects/${pid}/topics`, { opId: op(), id: topic, title: 'Push', body: 'Frage' });
    await admin.post(`/api/topics/${topic}/posts`, { opId: op(), id: randomUUID(), body: 'Die Glocke fehlt noch.\nSD hat bestätigt.' });
    await drain();
    expect((await last()).quote).toBe('Die Glocke fehlt noch.\nSD hat bestätigt.');
  });

  it('Gestaltung: Projekt vor Arbeitsgruppe vor Instanz; Logo als eingebettetes Bild, Knopf in der Farbe', async () => {
    const { renderWithBrand } = await import('../src/platform/mail.js');
    const mail = { to: 'x@werft.test', subject: 's', lines: ['Hallo'], quote: 'Zeile 1\nZeile <2>', facts: [['Termin', '01.12.2026']] as [string, string][], files: [{ name: 'Plan.pdf', size: 2048 }], button: { label: 'In Werft öffnen', url: 'http://localhost:3999/p/x' }, brand: { projectId: pid, workspaceId: ws, name: 'booking.MINT' } };
    let r = await renderWithBrand(mail);
    expect(r.brand.color).toBe('#c2410c'); expect(r.brand.logo).toBe(null);
    expect(r.html).toContain('Zeile 1<br>Zeile &lt;2&gt;'); expect(r.html).toContain('Plan.pdf'); expect(r.html).toContain('(2 KB)');
    expect(r.text).toContain('> Zeile 1\n> Zeile <2>'); expect(r.text).toContain('Termin: 01.12.2026'); expect(r.text).toContain('- Plan.pdf (2 KB)');
    expect((await admin.put('/api/appearance/instance/instance', { opId: op(), expectedVersion: 0, branding: { color: '#111111', logo: null, teamId: null } })).status).toBe(200);
    expect((await renderWithBrand(mail)).brand.color).toBe('#111111');
    expect((await admin.put(`/api/appearance/workspace/${ws}`, { opId: op(), expectedVersion: 0, branding: { color: '#1d4ed8', logo: PNG, teamId: null } })).status).toBe(200);
    r = await renderWithBrand(mail);
    expect(r.brand.color).toBe('#1d4ed8'); expect(r.brand.logo?.contentType).toBe('image/png');
    expect(r.html).toContain('src="cid:werft-logo@werft"'); expect(r.html).toContain('background:#1d4ed8');
    expect((await admin.put(`/api/appearance/project/${pid}`, { opId: op(), expectedVersion: 0, branding: { color: '#0f766e', logo: null, teamId: null } })).status).toBe(200);
    r = await renderWithBrand(mail);
    expect(r.brand.color).toBe('#0f766e'); expect(r.brand.logo?.contentType).toBe('image/png');
    // ohne Projekt: Arbeitsgruppe; ohne alles: Instanz
    expect((await renderWithBrand({ ...mail, brand: { workspaceId: ws } })).brand.color).toBe('#1d4ed8');
    expect((await renderWithBrand({ ...mail, brand: undefined })).brand.color).toBe('#111111');
  });
});
