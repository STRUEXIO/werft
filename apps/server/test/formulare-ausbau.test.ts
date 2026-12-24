import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * 0.99.0 (ADR 0099): Mehrfachauswahl und Zahl; Statusseite als eigener enger Zugang (Stand, Antworten, Ergänzen am
 * selben Vorgang, nie interne Notizen); E-Mail-Adresse bestätigen, bevor eine Einreichung in den Eingang kommt.
 */
dbDescribe('Formulare: neue Feldarten, Statusseite, E-Mail-Bestätigung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string;
  const as = () => client(app, ana.cookie);
  const pub = () => client(app);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* alle fälligen */
    }
  };
  const mails = async () => (await import('../src/platform/mail.js')).sentMails;
  const fields = [
    { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
    { key: 'email', label: 'E-Mail-Adresse', kind: 'email', required: true, role: 'email' },
    { key: 'tage', label: 'Welche Tage passen?', kind: 'multi', required: true, options: ['Freitag', 'Samstag', 'Sonntag'] },
    { key: 'schicht', label: 'Schicht am Samstag', kind: 'choice', required: false, options: ['früh', 'spät'], showIf: { key: 'tage', values: ['Samstag'] } },
    { key: 'personen', label: 'Wie viele kommen mit?', kind: 'number', required: false, min: 0, max: 5 },
  ];
  async function openForm(title: string, extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    const f = await as().post(`/api/projects/${pid}/forms`, { opId: op(), id, title, fields, ...extra });
    expect(f.status).toBe(201);
    const o = await as().patch(`/api/forms/${id}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    expect(o.status).toBe(200);
    return o.data as { id: string; token: string; verifyEmail: boolean; version: number };
  }

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data.id;
    const p = (await as().get(`/api/projects/${pid}`)).data;
    await as().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake'] } });
  });

  it('Mehrfachauswahl und Zahl: nur bekannte Werte, Grenzen, Bedingung auf Mehrfachauswahl; lesbarer Text', async () => {
    const f = await openForm('Helfer-Anmeldung');
    const send = (answers: Record<string, unknown>) => pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers });
    const bad = await send({ name: 'Lea', email: 'lea@example.test', tage: ['Montag'], personen: '9' });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.data.fieldErrors).sort()).toEqual(['personen', 'tage']);
    expect((await send({ name: 'Lea', email: 'lea@example.test', tage: [], personen: 'zwei' })).data.fieldErrors).toMatchObject({ tage: [expect.stringContaining('mindestens eine')], personen: ['Bitte eine Zahl angeben.'] });
    // Samstag gewählt → Schicht sichtbar; Reihenfolge wie im Formular, Dezimalkomma angenommen
    const ok = await send({ name: 'Lea', email: 'lea@example.test', tage: ['Sonntag', 'Samstag'], schicht: 'früh', personen: '2' });
    expect(ok.status).toBe(201);
    expect(ok.data.status).toMatch(/^[A-Za-z0-9_-]{49}$/);
    const items = (await as().get(`/api/projects/${pid}/intake`)).data.items as { id: string; subject: string }[];
    const body = (await as().get(`/api/intake/${items[0]!.id}`)).data.messages[0].body as string;
    expect(body).toContain('Welche Tage passen? Samstag, Sonntag');
    expect(body).toContain('Schicht am Samstag: früh');
    expect(body).toContain('Wie viele kommen mit? 2');
    // ohne Samstag fällt die Schicht weg
    const nur = await send({ name: 'Max', email: 'max@example.test', tage: ['Freitag'], schicht: 'spät' });
    expect(nur.status).toBe(201);
    // Struktur: Mehrfachauswahl braucht Optionen; Grenzen geordnet
    const st = async (fs: unknown[]) => (await as().post(`/api/projects/${pid}/forms`, { opId: op(), id: randomUUID(), title: 'x', fields: fs })).status;
    expect(await st([{ key: 'a', label: 'A', kind: 'multi', required: false }])).toBe(400);
    expect(await st([{ key: 'a', label: 'A', kind: 'number', required: false, min: 5, max: 1 }])).toBe(400);
  });

  it('Statusseite: Stand, eigene Angaben und Team-Antwort; keine internen Notizen; Ergänzen am selben Vorgang', async () => {
    const f = await openForm('Kreativbriefing');
    const r = await pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers: { name: 'Kim', email: 'kim@example.test', tage: ['Freitag'] } });
    const token = r.data.status as string;
    const s1 = await pub().get(`/api/status/${token}`);
    expect(s1.status).toBe(200);
    expect(s1.data).toMatchObject({ title: 'Kreativbriefing', receipt: r.data.receipt, state: 'received', canAdd: true });
    expect(s1.data.messages).toHaveLength(1);
    const itemId = (await as().get(`/api/projects/${pid}/intake`)).data.items.find((x: { receipt?: string; subject: string }) => x.subject === 'Kreativbriefing').id;
    await as().post(`/api/intake/${itemId}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'Intern: Budget knapp' });
    await as().post(`/api/intake/${itemId}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Danke! Bis wann brauchst du es?' });
    await drain();
    // Antwortmail trägt den Statuslink
    expect((await mails()).find((m) => m.to === 'kim@example.test')!.lines.join(' ')).toContain(`/stand/${token}`);
    const s2 = (await pub().get(`/api/status/${token}`)).data;
    expect(s2.state).toBe('clarify');
    expect(s2.messages.map((m: { from: string }) => m.from)).toEqual(['you', 'team']);
    expect(JSON.stringify(s2)).not.toContain('Budget knapp');
    expect(JSON.stringify(s2)).not.toContain(ana.id);
    // Ergänzen: idempotent über die ID, setzt „Antwort nötig“, kein zweiter Vorgang
    const add = { id: randomUUID(), body: 'Bis Ende November, gern als PDF.' };
    expect((await pub().post(`/api/status/${token}`, add)).status).toBe(201);
    expect((await pub().post(`/api/status/${token}`, add)).status).toBe(201);
    const d = (await as().get(`/api/intake/${itemId}`)).data;
    expect(d.messages.filter((m: { body: string }) => m.body === add.body)).toHaveLength(1);
    expect(d.item?.needsReply ?? d.needsReply).toBe(true);
    // falscher Schlüssel: unbekannt; abgeschlossen: kein Ergänzen mehr
    expect((await pub().get(`/api/status/${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`)).status).toBe(404);
    const it0 = (await as().get(`/api/intake/${itemId}`)).data;
    const version = it0.item?.version ?? it0.version;
    expect((await as().patch(`/api/intake/${itemId}`, { opId: op(), expectedVersion: version, patch: { state: 'closed', result: 'Briefing angenommen' } })).status).toBe(200);
    const s3 = (await pub().get(`/api/status/${token}`)).data;
    expect(s3).toMatchObject({ state: 'closed', canAdd: false });
    expect((await pub().post(`/api/status/${token}`, { id: randomUUID(), body: 'Noch was' })).status).toBe(422);
  });

  it('Antwort ohne Mailadresse: für Formular-Vorgänge erlaubt (Statusseite), nichts wird verschickt', async () => {
    const id = randomUUID();
    const nf = await as().post(`/api/projects/${pid}/forms`, { opId: op(), id, title: 'Interne Serviceanfrage', fields: [{ key: 'anliegen', label: 'Anliegen', kind: 'text', required: true, role: 'subject' }] });
    await as().patch(`/api/forms/${id}`, { opId: op(), expectedVersion: nf.data.version, patch: { state: 'open' } });
    const r = await pub().post(`/api/f/${nf.data.token}`, { submissionId: randomUUID(), answers: { anliegen: 'Beamer defekt' } });
    const itemId = (await as().get(`/api/projects/${pid}/intake`)).data.items.find((x: { subject: string }) => x.subject === 'Beamer defekt').id;
    await drain();
    const before = (await mails()).length;
    const out = await as().post(`/api/intake/${itemId}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Ersatzgerät liegt im Sekretariat.' });
    expect(out.status).toBe(201);
    expect(out.data).toMatchObject({ toEmail: null, delivery: null });
    await drain();
    expect((await mails()).length).toBe(before);
    expect((await pub().get(`/api/status/${r.data.status}`)).data.messages.at(-1)).toMatchObject({ from: 'team', body: 'Ersatzgerät liegt im Sekretariat.' });
  });

  it('E-Mail bestätigen: erst nach dem Klick im Eingang; zweiter Klick gleiche Quittung; ohne E-Mail-Pflichtfeld nicht einschaltbar', async () => {
    const f = await openForm('Workshop-Anfrage', { verifyEmail: true });
    expect(f.verifyEmail).toBe(true);
    const sub = { submissionId: randomUUID(), answers: { name: 'Pia', email: 'Pia@Example.test', tage: ['Samstag'], schicht: 'spät' } };
    const r = await pub().post(`/api/f/${f.token}`, sub);
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ receipt: null, status: null, pending: true });
    // erneutes Absenden: keine zweite Mail
    expect((await pub().post(`/api/f/${f.token}`, sub)).data.pending).toBe(true);
    await drain();
    const sent = (await mails()).filter((m) => m.to === 'pia@example.test');
    expect(sent).toHaveLength(1);
    const link = sent[0]!.button!.url.split('/f/bestaetigen/')[1]!;
    // vorher nichts im Eingang
    const count = async () => (await as().get(`/api/projects/${pid}/intake`)).data.items.filter((x: { subject: string }) => x.subject === 'Workshop-Anfrage').length;
    expect(await count()).toBe(0);
    const c1 = await pub().post(`/api/f/confirm/${link}`, {});
    expect(c1.status).toBe(200);
    expect(c1.data.receipt).toMatch(/\S/);
    expect(c1.data.status).toMatch(/^[A-Za-z0-9_-]{49}$/);
    const c2 = await pub().post(`/api/f/confirm/${link}`, {});
    expect(c2.data.receipt).toBe(c1.data.receipt);
    expect(await count()).toBe(1);
    expect((await pub().post(`/api/f/confirm/${'x'.repeat(32)}`, {})).status).toBe(410);
    // ohne Pflichtfeld „E-Mail“ nicht einschaltbar
    const id = randomUUID();
    const nf = await as().post(`/api/projects/${pid}/forms`, { opId: op(), id, title: 'Ohne Mail', fields: [{ key: 'a', label: 'A', kind: 'text', required: true }], verifyEmail: true });
    expect(nf.status).toBe(422);
  });

  it('Aufräumen: unbestätigte Einreichungen verfallen', async () => {
    const f = await openForm('Verfall', { verifyEmail: true });
    await pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers: { name: 'Ole', email: 'ole@example.test', tage: ['Freitag'] } });
    const { purgePending } = await import('../src/modules/intake/forms.js');
    expect(await purgePending(new Date(Date.now() + 24 * 3_600_000))).toBeGreaterThanOrEqual(1);
  });
});
