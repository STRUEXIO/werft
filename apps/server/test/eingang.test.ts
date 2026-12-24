import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Projekteingang (ADR 0064, G03 + Ergänzungsbericht „Eingang“): manueller Vorgang, Zustände, Zuständigkeit,
 * Aufgabe ableiten (atomar, Doppelschutz), Zuordnen, interne Notiz vs. Antwort, Formular (öffentlich, Quittung,
 * doppelte Zustellung), Rechte (Gäste/eingeschränkte Mitglieder sehen nichts), Duplizieren (Formular als Entwurf).
 */
dbDescribe('Projekteingang', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const pub = () => client(app);
  const drain = async () => {
    const { runOneJob } = await import('../src/platform/jobs.js');
    while (await runOneJob()) {
      /* alle fälligen */
    }
  };
  const mails = async () => (await import('../src/platform/mail.js')).sentMails;
  const item = async (id: string) => (await as(ana).get(`/api/intake/${id}`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Workshops' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake', 'talk'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kunde@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Karla Kundin', password: 'geheim-1234' });
    const cookie = cookieFrom(acc.res);
    gast = { cookie, id: (await client(app, cookie).get('/api/me')).data.user.id };
  });

  it('manueller Vorgang: anlegen, Zähler, Zuständigkeit (nur Berechtigte), Hinweis an die Zuständige', async () => {
    const id = randomUUID();
    const r = await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Anfrage Robotik-Workshop', body: 'Hallo, wir möchten im März einen Workshop.', senderName: 'Schule Nord', senderEmail: 'info@schule-nord.test' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ source: 'manual', state: 'new', messages: 1, relations: 0 });
    expect(r.data.receipt).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    const page = (await as(ben).get(`/api/projects/${pid}/intake`)).data;
    expect(page.counts.new).toBe(1);
    expect(page.items.map((x: { subject: string }) => x.subject)).toEqual(['Anfrage Robotik-Workshop']);
    const v = r.data.version;
    expect((await as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: v, patch: { assigneeId: gast.id } })).status).toBe(422);
    const u = await as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: v, patch: { assigneeId: ben.id, state: 'clarify' } });
    expect(u.data).toMatchObject({ assigneeId: ben.id, state: 'clarify' });
    const inbox = (await as(ben).get('/api/notifications')).data.items;
    expect(inbox[0]).toMatchObject({ kind: 'intake_assigned', intakeId: id, title: 'Anfrage Robotik-Workshop' });
    // veraltete Version: Konflikt, kein stilles Überschreiben
    expect((await as(ben).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: v, patch: { state: 'closed' } })).status).toBe(409);
  });

  it('Gäste und eingeschränkte Mitglieder sehen den Eingang nicht – weder Liste, Werkzeug, Verlauf noch Verknüpfung', async () => {
    expect((await as(gast).get(`/api/projects/${pid}/intake`)).status).toBe(404);
    const snap = (await as(gast).get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.project.tools).not.toContain('intake');
    const id = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items[0].id;
    expect((await as(gast).get(`/api/intake/${id}`)).status).toBe(404);
    expect((await as(gast).post(`/api/projects/${pid}/intake`, { opId: op(), id: randomUUID(), subject: 'x' })).status).toBe(403);
    const act = (await as(gast).get(`/api/projects/${pid}/activity`)).data.items as { type?: string; meta: { kind?: string } }[];
    expect(act.some((a) => String(a.meta?.kind ?? '').startsWith('intake'))).toBe(false);
    // Mitglied mit „Ausführen“: kein Eingang
    const m = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members.find((x: { userId: string }) => x.userId === ben.id);
    await as(ana).patch(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: m.version, patch: { profile: { access: 'execute', onlyAssigned: false, ownCreated: false, material: true } } });
    expect((await as(ben).get(`/api/projects/${pid}/intake`)).status).toBe(404);
    const m2 = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members.find((x: { userId: string }) => x.userId === ben.id);
    await as(ana).patch(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: m2.version, patch: { profile: null } });
    expect((await as(ben).get(`/api/projects/${pid}/intake`)).status).toBe(200);
  });

  it('Aufgabe ableiten: atomar mit Herkunft; zweites Ableiten zeigt vorhandene Arbeit; Zuordnen ohne Duplikat', async () => {
    const id = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items[0].id;
    const t = await as(ben).post(`/api/intake/${id}/tasks`, { opId: op(), title: 'Workshop Robotik planen' });
    expect(t.status).toBe(201);
    const after = await item(id);
    expect(after.item).toMatchObject({ state: 'assigned', relations: 1 });
    const linked = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${t.data.id}`)).data.items;
    expect(linked).toEqual([expect.objectContaining({ kind: 'intake', id, relation: 'origin', title: 'Anfrage Robotik-Workshop' })]);
    // Gast sieht die Aufgabe, aber nicht den Vorgang
    expect((await as(gast).get(`/api/projects/${pid}/links?kind=task&id=${t.data.id}`)).data.items).toEqual([]);
    const again = await as(ben).post(`/api/intake/${id}/tasks`, { opId: op(), title: 'Nochmal' });
    expect(again.status).toBe(409);
    expect(again.data.code).toBe('already_derived');
    expect(again.data.current).toEqual([{ id: t.data.id, title: 'Workshop Robotik planen' }]);
    // Wiederholung derselben Operation liefert dasselbe Ergebnis (keine zweite Aufgabe)
    const opId = op();
    const x1 = await as(ben).post(`/api/intake/${id}/tasks`, { opId, title: 'Bewusst zweite', again: true });
    const x2 = await as(ben).post(`/api/intake/${id}/tasks`, { opId, title: 'Bewusst zweite', again: true });
    expect(x1.data.id).toBe(x2.data.id);
    // zweiter Vorgang wird derselben Aufgabe zugeordnet
    const id2 = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: id2, subject: 'Nachfrage Robotik' });
    expect((await as(ana).put(`/api/intake/${id2}/relations`, { opId: op(), to: { kind: 'task', id: t.data.id }, on: true })).status).toBe(200);
    expect((await item(id2)).item).toMatchObject({ state: 'assigned', relations: 1 });
    const both = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${t.data.id}`)).data.items;
    expect(both.map((x: { relation: string | null }) => x.relation).sort()).toEqual([null, 'origin'].sort());
    // Abschließen erledigt die Aufgabe nicht
    const v = (await item(id)).item.version;
    await as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: v, patch: { state: 'closed', result: 'Termin vereinbart' } });
    expect((await as(ana).get(`/api/tasks/${t.data.id}`)).data.completedAt).toBeNull();
  });

  it('interne Notiz bleibt intern; Antwort geht als Mail mit Thread-Kopfdaten an die Absenderadresse', async () => {
    const id = (await as(ana).get(`/api/projects/${pid}/intake?state=closed`)).data.items[0].id;
    (await mails()).length = 0;
    await as(ana).post(`/api/intake/${id}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'Intern: Budget prüfen' });
    const out = await as(ana).post(`/api/intake/${id}/messages`, { opId: op(), id: randomUUID(), direction: 'out', body: 'Gern – passt der 12. März?' });
    expect(out.status).toBe(201);
    expect(out.data).toMatchObject({ direction: 'out', toEmail: 'info@schule-nord.test', delivery: 'queued' });
    await drain();
    const sent = (await mails()).filter((m) => m.to === 'info@schule-nord.test');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'info@schule-nord.test', messageId: expect.stringMatching(/^<intake\./) });
    expect(sent[0]!.subject).toContain('Anfrage Robotik-Workshop');
    expect(JSON.stringify(sent[0])).not.toContain('Budget prüfen');
    const d = await item(id);
    expect(d.messages.map((m: { direction: string; delivery: string | null }) => `${m.direction}:${m.delivery}`)).toEqual(['in:null', 'internal:null', 'out:sent']);
  });

  it('Formular: Entwurf nicht öffentlich; offen → Quittung; doppelte Zustellung = ein Vorgang; Prüfung; Honigtopf', async () => {
    const fid = randomUUID();
    const f = await as(ana).post(`/api/projects/${pid}/forms`, {
      opId: op(),
      id: fid,
      title: 'Workshop anfragen',
      intro: 'Wir melden uns innerhalb einer Woche.',
      confirm: 'Danke! Wir melden uns.',
      fields: [
        { key: 'thema', label: 'Thema', kind: 'text', required: true, role: 'subject' },
        { key: 'name', label: 'Name', kind: 'text', required: true, role: 'name' },
        { key: 'mail', label: 'E-Mail', kind: 'email', required: true, role: 'email' },
        { key: 'art', label: 'Format', kind: 'choice', required: false, options: ['vor Ort', 'online'] },
        { key: 'ok', label: 'Datenschutz gelesen', kind: 'check', required: true },
      ],
    });
    expect(f.status).toBe(201);
    expect(f.data.state).toBe('draft');
    expect((await as(ben).get(`/api/projects/${pid}/forms`)).status).toBe(403);
    const token = f.data.token;
    expect((await pub().get(`/api/f/${token}`)).status).toBe(410);
    await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.data.version, patch: { state: 'open' } });
    const view = (await pub().get(`/api/f/${token}`)).data;
    expect(view).toMatchObject({ title: 'Workshop anfragen', fields: expect.any(Array) });
    expect(JSON.stringify(view)).not.toContain(pid);
    const answers = { thema: 'Lego-Roboter', name: 'Tom Lehrer', mail: 'Tom@Schule.test', art: 'online', ok: true };
    const bad = await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers: { ...answers, mail: 'kaputt', art: 'per Brief' } });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.data.fieldErrors).sort()).toEqual(['art', 'mail']);
    const sid = randomUUID();
    const s1 = await pub().post(`/api/f/${token}`, { submissionId: sid, answers });
    expect(s1.status).toBe(201);
    expect(s1.data.confirm).toBe('Danke! Wir melden uns.');
    const s2 = await pub().post(`/api/f/${token}`, { submissionId: sid, answers });
    const s3 = await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers });
    expect(s2.data.receipt).toBe(s1.data.receipt);
    expect(s3.data.receipt).toBe(s1.data.receipt);
    await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers: { ...answers, thema: 'Spam' }, website: 'http://spam.test' });
    const list = (await as(ana).get(`/api/projects/${pid}/intake?state=new`)).data.items.filter((x: { source: string }) => x.source === 'form');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ subject: 'Lego-Roboter', senderName: 'Tom Lehrer', senderEmail: 'tom@schule.test', formTitle: 'Workshop anfragen', receipt: s1.data.receipt });
    const d = await item(list[0].id);
    expect(d.messages[0].body).toContain('Format: online');
    expect(d.messages[0].body).toContain('Datenschutz gelesen: ja');
    expect((await as(ana).get('/api/notifications')).data.items.some((n: { kind: string; intakeId: string }) => n.kind === 'intake' && n.intakeId === list[0].id)).toBe(true);
    // pausiert → nimmt nichts an
    const cur = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items[0];
    expect(cur.submissions).toBe(1);
    await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: cur.version, patch: { state: 'paused' } });
    expect((await pub().post(`/api/f/${token}`, { submissionId: randomUUID(), answers })).status).toBe(410);
    expect((await pub().get('/api/f/kein-gueltiges-token-123')).status).toBe(404);
  });

  it('Duplizieren: Formular als Entwurf mit neuer Adresse, keine Vorgänge', async () => {
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Workshops 2027' })).data;
    const forms = (await as(ana).get(`/api/projects/${copy.id}/forms`)).data.items;
    const orig = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items;
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({ state: 'draft', submissions: 0 });
    expect(forms[0].token).not.toBe(orig[0].token);
    expect((await as(ana).get(`/api/projects/${copy.id}/intake`)).data.items).toEqual([]);
  });

  it('ADR 0250: Reiterzähler – Neues für alle mit Eingangsrecht, Zugewiesenes nur für die Zuständige, Gäste 0', async () => {
    const waiting = async (u: User) => (await as(u).get(`/api/projects/${pid}/waiting`)).data as { intake: number; approvals: number };
    const all = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { id: string; state: string; assigneeId: string | null }[];
    const fresh = all.filter((x) => x.state === 'new').length;
    const bens = all.filter((x) => ['clarify', 'assigned'].includes(x.state) && x.assigneeId === ben.id).length;
    expect((await waiting(ben)).intake).toBe(fresh + bens);
    const id = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Noch eine Anfrage' });
    expect((await waiting(ben)).intake).toBe(fresh + bens + 1);
    expect(await waiting(gast)).toEqual({ intake: 0, approvals: 0 });
  });

  it('ADR 0252: Formular löschen – nur Leitung, Versionsprüfung, Adresse ungültig, Vorgänge bleiben', async () => {
    const fid = randomUUID();
    const f = (await as(ana).post(`/api/projects/${pid}/forms`, { opId: op(), id: fid, title: 'Wegwerfformular', fields: [{ key: 'thema', label: 'Thema', kind: 'text', required: true, role: 'subject' }] })).data;
    const opened = (await as(ana).patch(`/api/forms/${fid}`, { opId: op(), expectedVersion: f.version, patch: { state: 'open' } })).data;
    expect((await pub().post(`/api/f/${f.token}`, { submissionId: randomUUID(), answers: { thema: 'Bleibt im Eingang' } })).status).toBe(201);
    expect((await as(ben).del(`/api/forms/${fid}`, { opId: op(), expectedVersion: opened.version })).status).toBe(403);
    expect((await as(ana).del(`/api/forms/${fid}`, { opId: op(), expectedVersion: opened.version - 1 })).status).toBe(409);
    const opId = op();
    expect((await as(ana).del(`/api/forms/${fid}`, { opId, expectedVersion: opened.version })).status).toBe(200);
    expect((await as(ana).get(`/api/projects/${pid}/forms`)).data.items.some((x: { id: string }) => x.id === fid)).toBe(false);
    expect((await pub().get(`/api/f/${f.token}`)).status).toBe(404);
    const items = (await as(ana).get(`/api/projects/${pid}/intake`)).data.items as { subject: string }[];
    expect(items.some((x) => x.subject === 'Bleibt im Eingang')).toBe(true);
    expect((await as(ana).del(`/api/forms/${fid}`, { opId: op(), expectedVersion: opened.version })).status).toBe(404);
  });
});
